using System.Buffers;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;

namespace LeseLang.Operations;

// One bounded byte reader owns stdout, including any bytes following the LF.
// PeekAsync starts a read without consuming the first byte of the next frame.
internal sealed class WorkerWire(Stream input)
{
    internal const int RequestLimit = 64 * 1024;
    private const int FrameLimit = 512 * 1024;
    internal static readonly UTF8Encoding Utf8 = new(false, true);
    private static readonly JsonDocumentOptions StrictJson = new() { AllowDuplicateProperties = false, MaxDepth = 32 };
    private static readonly JsonSerializerOptions OutputJson = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private readonly byte[] buffer = new byte[4096];
    private int offset, end;

    internal async Task<bool> PeekAsync(CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (offset < end) return true;
        offset = 0;
        end = await input.ReadAsync(buffer, token).ConfigureAwait(false);
        return end != 0;
    }

    internal async Task<ReadOnlyMemory<byte>> ReadFrameAsync(CancellationToken token)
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

    internal static JsonDocument Parse(ReadOnlyMemory<byte> bytes)
    {
        Utf8.GetCharCount(bytes.Span);
        return JsonDocument.Parse(bytes, StrictJson);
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
    internal static Task WriteFrameAsync(Stream output, object value, int limit, CancellationToken token) =>
        SendAsync(output, Encode(value, limit, null), token);

    internal async Task RequireEndAsync(CancellationToken token)
    {
        if (await PeekAsync(token).ConfigureAwait(false)) throw new InvalidDataException("Output after the terminal report");
    }

    internal static void Fields(JsonElement value, params ReadOnlySpan<string> names)
    {
        if (value.ValueKind != JsonValueKind.Object || value.GetPropertyCount() != names.Length)
            throw new InvalidDataException("Invalid worker record");
        foreach (string name in names)
            if (!value.TryGetProperty(name, out _)) throw new InvalidDataException("Missing worker field " + name);
    }

    internal static int Number(JsonElement value, string name)
    {
        var field = value.GetProperty(name);
        if (field.ValueKind != JsonValueKind.Number || !field.TryGetInt32(out int n) || n < 0
            || field.GetRawText() != n.ToString(System.Globalization.CultureInfo.InvariantCulture))
            throw new InvalidDataException("Invalid worker integer " + name);
        return n;
    }

    internal static string Text(JsonElement value, string name) =>
        value.GetProperty(name).GetString() ?? throw new InvalidDataException("Invalid worker text " + name);
}
