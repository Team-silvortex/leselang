using System.Runtime.CompilerServices;
using System.Text.Json;

namespace LeseLang.Operations;

public enum LogLevel { Debug, Info, Warn, Error }

/// <summary>Per-execution metadata subscription with a synchronous sink. The application owns retention.</summary>
public sealed class SessionLog
{
    public string SessionId { get; }
    public LogLevel Minimum { get; }
    private readonly Action<JsonElement> sink;

    public SessionLog(string sessionId, LogLevel minimum, Action<JsonElement> sink)
    {
        if (sessionId is not { Length: >= 1 and <= 64 } || !sessionId.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-' or '.'))
            throw new ArgumentException("Invalid log session id", nameof(sessionId));
        if (!Enum.IsDefined(minimum)) throw new ArgumentOutOfRangeException(nameof(minimum));
        ArgumentNullException.ThrowIfNull(sink);
        // An async void delegate returns before delivery finishes and its exceptions
        // escape the per-execution sink boundary.
        if (sink.GetInvocationList().Any(callback => callback.Method.IsDefined(typeof(AsyncStateMachineAttribute), false)))
            throw new ArgumentException("Session log subscribers must be synchronous.", nameof(sink));
        SessionId = sessionId;
        Minimum = minimum;
        this.sink = sink;
    }

    // stderr also carries human diagnostics. Only complete, bounded runtime records reach the sink.
    internal sealed class Reader(SessionLog subscription, OperationRegistry registry)
    {
        private readonly byte[] line = new byte[2048];
        private int used;
        private bool detached;

        internal void Read(ReadOnlySpan<byte> chunk)
        {
            foreach (byte b in chunk)
            {
                if (detached) return;
                if (b == '\n')
                {
                    if (used > 0 && used <= line.Length) Deliver(line.AsMemory(0, used));
                    used = 0;
                }
                else if (used < line.Length) line[used++] = b;
                else used = line.Length + 1;
            }
        }

        private void Deliver(ReadOnlyMemory<byte> bytes)
        {
            try
            {
                using var document = WorkerWire.Parse(bytes);
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object
                    || !root.TryGetProperty("schema_version", out var version) || !version.TryGetInt32(out var v) || v != 1
                    || !root.TryGetProperty("kind", out var kind) || kind.GetString() != "lese_log"
                    || !root.TryGetProperty("session_id", out var session) || session.GetString() != subscription.SessionId
                    || !root.TryGetProperty("event", out var name)
                    || !root.TryGetProperty("fuel_remaining", out var fuel) || !fuel.TryGetUInt64(out _)) return;
                LogLevel? level = name.GetString() switch {
                    "effect_requested" or "effect_authorized" or "effect_dispatched" or "effect_accepted" => LogLevel.Debug,
                    "session_started" or "session_completed" => LogLevel.Info,
                    "effect_rejected" or "session_cancelled" or "log_truncated" => LogLevel.Warn,
                    "session_failed" => LogLevel.Error,
                    _ => null
                };
                if (level is null || level < subscription.Minimum || !root.TryGetProperty("level", out var severity)
                    || severity.GetString() != level.Value.ToString().ToLowerInvariant()) return;
                bool index = false, operation = false;
                foreach (var field in root.EnumerateObject())
                {
                    switch (field.Name)
                    {
                        case "schema_version" or "kind" or "session_id" or "level" or "event" or "fuel_remaining": break;
                        case "effect_index":
                            if (!field.Value.TryGetUInt64(out var n) || n == 0) return;
                            index = true;
                            break;
                        case "operation":
                            if (field.Value.GetString() is not string op || !registry.Declares(op)) return;
                            operation = true;
                            break;
                        case "stage":
                            if (field.Value.GetString() is not ("poll" or "authorize" or "dispatch" or "accept" or "cancel" or "output")) return;
                            break;
                        default: return;
                    }
                }
                if (index != operation) return;
                var record = root.Clone();
                try { subscription.sink(record); }
                catch (Exception) { detached = true; }
            }
            catch (Exception e) when (e is JsonException or InvalidOperationException or System.Text.DecoderFallbackException)
            { /* Ignore non-log lines on this diagnostic stream. */ }
        }
    }
}
