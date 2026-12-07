using System.Buffers;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace LeseLang.Operations;

/// <summary>Reads bounded LF-delimited frames from a caller-owned worker stream.
/// Use one reader per stream and await a pending read or peek before starting the next.</summary>
public sealed class WorkerWire(Stream input)
{
    /// <summary>Maximum registered GUI or scalar request frame size in bytes, including LF.</summary>
    public static int RequestLimit => 64 * 1024;
    private const int FrameLimit = 512 * 1024;
    internal static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly JsonDocumentOptions StrictJson = new() { AllowDuplicateProperties = false, MaxDepth = 32 };
    private static readonly JsonSerializerOptions OutputJson = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private readonly byte[] buffer = new byte[4096];
    private readonly HashSet<string> challenges = new(StringComparer.Ordinal);
    private int offset, end;

    /// <summary>Admit one request challenge before dispatch. A session accepts up to 256
    /// distinct lowercase hex challenges of 32 bytes each. Retire the session on refusal.</summary>
    public bool TryAcceptChallenge(string? challenge) =>
        challenges.Count < 256 && challenge is { Length: 64 }
        && challenge.All(c => char.IsAsciiDigit(c) || c is >= 'a' and <= 'f') && challenges.Add(challenge);

    /// <summary>Wait for input or EOF without consuming the next byte.</summary>
    public async Task<bool> PeekAsync(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (offset < end) return true;
        offset = 0;
        end = await input.ReadAsync(buffer, token).ConfigureAwait(false);
        return end != 0;
    }

    /// <summary>Return an independent frame including LF, up to 512 KiB.</summary>
    public async Task<ReadOnlyMemory<byte>> ReadFrameAsync(CancellationToken token)
    {
        ArrayBufferWriter<byte>? fragments = null;
        while (await PeekAsync(token).ConfigureAwait(false))
        {
            int lf = Array.IndexOf(buffer, (byte)'\n', offset, end - offset);
            int start = offset;
            offset = lf < 0 ? end : lf + 1;
            int count = offset - start;
            int length = (fragments?.WrittenCount ?? 0) + count;
            if (length > FrameLimit || (length == FrameLimit && lf < 0))
                throw new InvalidDataException("Oversized worker frame");
            // The v4 carrier starts reading the next frame while dispatch still owns this one.
            if (lf >= 0 && fragments is null) return buffer.AsSpan(start, count).ToArray();
            fragments ??= new ArrayBufferWriter<byte>(count);
            fragments.Write(buffer.AsSpan(start, count));
            if (lf >= 0) return fragments.WrittenMemory;
        }
        throw new EndOfStreamException("Worker closed without a complete frame");
    }

    /// <summary>Parse strict UTF-8 JSON with unique fields and at most 32 levels.
    /// The caller owns the document, applies the message's size limit, and keeps the
    /// input memory unchanged until disposing the document.</summary>
    public static JsonDocument Parse(ReadOnlyMemory<byte> bytes)
    {
        Utf8.GetCharCount(bytes.Span);
        return JsonDocument.Parse(bytes, StrictJson);
    }

    /// <summary>Check the 32 KiB compact UTF-8 budget of an inner v4 scalar request.
    /// The caller also checks the request schema and canonical integer metadata.</summary>
    public static void RequireScalarRequestSize(JsonElement request)
    {
        const int limit = 32 * 1024;
        var raw = JsonMarshal.GetRawUtf8Value(request);
        // Removing whitespace and using minimal string escapes only shortens valid v4 JSON.
        if (raw.Length <= limit) return;
        var tokens = new Utf8JsonReader(raw, new JsonReaderOptions { MaxDepth = 32 });
        int size = 0;
        bool afterValue = false;
        while (tokens.Read())
        {
            var kind = tokens.TokenType;
            if (afterValue && kind is not (JsonTokenType.EndObject or JsonTokenType.EndArray)) size++; // comma
            size += kind switch
            {
                JsonTokenType.StartObject or JsonTokenType.EndObject or JsonTokenType.StartArray or JsonTokenType.EndArray => 1,
                JsonTokenType.PropertyName => QuotedStringSize(ref tokens) + 1, // colon
                JsonTokenType.String => QuotedStringSize(ref tokens),
                _ => tokens.ValueSpan.Length
            };
            if (size > limit) throw new InvalidDataException("Oversized scalar request");
            afterValue = kind is not (JsonTokenType.StartObject or JsonTokenType.StartArray or JsonTokenType.PropertyName);
        }
    }

    private static int QuotedStringSize(ref Utf8JsonReader tokens)
    {
        if (!tokens.ValueIsEscaped) return 2 + tokens.ValueSpan.Length;
        string value = tokens.GetString()!;
        int size = 2 + Utf8.GetByteCount(value);
        foreach (char c in value)
        {
            if (c is '"' or '\\' or '\b' or '\f' or '\n' or '\r' or '\t') size++;
            else if (c < ' ') size += 5; // Other control bytes become six-byte \u00xx escapes.
        }
        return size;
    }

    internal static byte[] Encode(object value, int limit) => Encode(value, limit, OutputJson);

    private static byte[] Encode(object value, int limit, JsonSerializerOptions? options)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value, options);
        if (bytes.Length + 1 > limit) throw new InvalidDataException("Oversized worker input");
        Array.Resize(ref bytes, bytes.Length + 1);
        bytes[^1] = (byte)'\n';
        return bytes;
    }

    internal static async Task SendAsync(Stream stdin, byte[] frame, CancellationToken token)
    {
        // Process can buffer redirected stdin on Windows. Deliver this complete
        // record before waiting for the corresponding worker output.
        await stdin.WriteAsync(frame, token).ConfigureAwait(false);
        await stdin.FlushAsync(token).ConfigureAwait(false);
    }

    // GUI v3 uses the default JSON encoder. Scalar v4 uses OutputJson for its wire-size budget.
    /// <summary>Write and flush one JSON frame using the default .NET JSON encoder.
    /// The supplied byte limit includes LF.</summary>
    public static Task WriteFrameAsync(Stream output, object value, int limit, CancellationToken token) =>
        SendAsync(output, Encode(value, limit, null), token);

    /// <summary>Require EOF after the terminal frame, including any bytes already buffered.</summary>
    public async Task RequireEndAsync(CancellationToken token)
    {
        if (await PeekAsync(token).ConfigureAwait(false)) throw new InvalidDataException("Output after the terminal report");
    }

    /// <summary>Require the exact set of fields in an object from a parsed frame.
    /// Each expected field name must be unique.</summary>
    public static void Fields(JsonElement value, params ReadOnlySpan<string> names)
    {
        RequireDeclaredFields(value, names);
        for (int i = 1; i < names.Length; i++)
            if (names[..i].Contains(names[i])) throw new InvalidDataException("Duplicate expected worker field " + names[i]);
    }

    // Scalar v4 record schemas have fixed, distinct field names.
    internal static void RequireDeclaredFields(JsonElement value, params ReadOnlySpan<string> names)
    {
        if (value.ValueKind != JsonValueKind.Object || value.GetPropertyCount() != names.Length)
            throw new InvalidDataException("Invalid worker record");
        foreach (string name in names)
            if (!value.TryGetProperty(name, out _)) throw new InvalidDataException("Missing worker field " + name);
    }

    /// <summary>Read a nonnegative Int32 field in canonical decimal notation.</summary>
    public static int Number(JsonElement value, string name)
    {
        var field = value.GetProperty(name);
        if (field.ValueKind != JsonValueKind.Number || !field.TryGetInt32(out int n) || n < 0
            || field.GetRawText() != n.ToString(System.Globalization.CultureInfo.InvariantCulture))
            throw new InvalidDataException("Invalid worker integer " + name);
        return n;
    }

    /// <summary>Read a non-null JSON string field.</summary>
    public static string Text(JsonElement value, string name) =>
        value.GetProperty(name).GetString() ?? throw new InvalidDataException("Invalid worker text " + name);
}
