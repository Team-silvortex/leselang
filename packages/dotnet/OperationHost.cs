using System.Diagnostics;
using System.Text.Json;
using static LeseLang.Operations.WorkerWire;

namespace LeseLang.Operations;

/// <summary>Evidence from a cleanly completed VM. The application verifies its intended state change.</summary>
public sealed record OperationReport(string ResultType, JsonElement Result, int Effects, ulong FuelRemaining);

/// <summary>A selected result in Effect order. RequestId counts all Effects, starting at one.</summary>
public sealed record OperationReceipt(string Operation, int RequestId, string? Value);

/// <summary>Runs one task at a time through a fresh process and an application-owned registry.</summary>
public sealed class OperationHost
{
    private const string Profile = "lese.operations";
    private readonly string executable;
    private readonly OperationRegistry registry;
    private readonly Func<IReadOnlyCollection<string>> grants;
    private readonly string epoch = Guid.NewGuid().ToString("N");
    private int active;

    public OperationHost(string executable, OperationRegistry registry, Func<IReadOnlyCollection<string>> grants)
    {
        if (!Path.IsPathFullyQualified(executable)) throw new ArgumentException("Expected an absolute worker path", nameof(executable));
        this.executable = executable;
        this.registry = registry ?? throw new ArgumentNullException(nameof(registry));
        this.grants = grants ?? throw new ArgumentNullException(nameof(grants));
    }

    public JsonElement Describe() =>
        JsonSerializer.SerializeToElement(new { schema_version = 1, profile = Profile, operations = registry.Describe() });

    public Task<OperationReport> ExecuteAsync(string source, IReadOnlyDictionary<string, string> arguments,
        CancellationToken cancellationToken = default) =>
        ExecuteCoreAsync(source, arguments, null, static (report, _) => report, null, cancellationToken);

    public Task<OperationReport> ExecuteLoggedAsync(string source, IReadOnlyDictionary<string, string> arguments,
        SessionLog log, CancellationToken cancellationToken = default) =>
        ExecuteCoreAsync(source, arguments, null, static (report, _) => report,
            log ?? throw new ArgumentNullException(nameof(log)), cancellationToken);

    /// <summary>Give the application selected identifiers only after this execution completes cleanly.
    /// Integers remain decimal strings and an absent optional string is null.</summary>
    public Task<bool> ExecuteVerifiedAsync(string source, IReadOnlyDictionary<string, string> arguments,
        IReadOnlyCollection<string> receiptOperations, Func<OperationReport, IReadOnlyList<OperationReceipt>, bool> verify,
        CancellationToken cancellationToken = default, SessionLog? log = null) =>
        ExecuteCoreAsync(source, arguments, receiptOperations ?? throw new ArgumentNullException(nameof(receiptOperations)),
            verify ?? throw new ArgumentNullException(nameof(verify)), log, cancellationToken);

    private sealed class ReceiptSelection
    {
        private readonly HashSet<string> names = new(StringComparer.Ordinal);
        private readonly List<OperationReceipt> items = [];

        internal ReceiptSelection(OperationRegistry registry, IReadOnlyCollection<string> receiptOperations)
        {
            foreach (string name in receiptOperations)
                if (name is null || !registry.CanIssueReceipt(name) || !names.Add(name))
                    throw new ArgumentException("Invalid operation receipt selection.", nameof(receiptOperations));
        }

        internal void Record(string operation, int serial, JsonElement result)
        {
            if (names.Contains(operation)) items.Add(new(operation, serial, result.GetString()));
        }

        internal IReadOnlyList<OperationReceipt> Freeze() => items.AsReadOnly();
    }

    private async Task<T> ExecuteCoreAsync<T>(string source, IReadOnlyDictionary<string, string> arguments,
        IReadOnlyCollection<string>? receiptOperations, Func<OperationReport, IReadOnlyList<OperationReceipt>, T> complete,
        SessionLog? log, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (Interlocked.CompareExchange(ref active, 1, 0) != 0) throw new InvalidOperationException("An operation task is already active");
        Scope? scope = null;
        try
        {
            var receipts = receiptOperations is null ? null : new ReceiptSelection(registry, receiptOperations);
            var inputs = CopyInputs(source, arguments);
            var admitted = CurrentGrants();
            scope = new Scope("operations", epoch, Guid.NewGuid().ToString("N"));
            var start = Encode(new { agent_worker_version = 4, kind = "start", profile = Profile, scope,
                source, arguments = inputs, operations = registry.Describe(), grants = admitted }, 128 * 1024);
            var report = await RunAsync(scope, start, admitted, receipts, log, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            var result = complete(report, receipts?.Freeze() ?? []);
            cancellationToken.ThrowIfCancellationRequested();
            return result;
        }
        // An application may rethrow a previous execution's exception.
        catch (OperationInterruptedException error) when (!ReferenceEquals(error.Session, scope?.session))
        {
            throw new InvalidOperationException("Unrelated operation interruption.");
        }
        finally { Volatile.Write(ref active, 0); }
    }

    private static Dictionary<string, string> CopyInputs(string source, IReadOnlyDictionary<string, string> arguments)
    {
        if (source is null || source.Contains('\0') || Utf8.GetByteCount(source) > 16 * 1024)
            throw new ArgumentException("Invalid task source", nameof(source));
        ArgumentNullException.ThrowIfNull(arguments);
        var copy = new Dictionary<string, string>(StringComparer.Ordinal);
        int total = 0;
        foreach (var (name, value) in arguments)
        {
            if (copy.Count >= 8 || !OperationRegistry.Identifier(name) || value is null || value.Contains('\0'))
                throw new ArgumentException("Invalid task argument", nameof(arguments));
            int bytes = Utf8.GetByteCount(value);
            total += bytes;
            if (bytes > 4096 || total > 16 * 1024) throw new ArgumentException("Task arguments exceed the byte limit", nameof(arguments));
            copy.Add(name, value);
        }
        return copy;
    }

    private HashSet<string> CurrentGrants()
    {
        var current = new HashSet<string>(StringComparer.Ordinal);
        foreach (var cap in grants())
            if (!registry.Capabilities.Contains(cap) || !current.Add(cap)) throw new InvalidOperationException("Invalid application grants");
        return current;
    }

    private sealed record Scope(string window, string epoch, string session);

    private async Task<OperationReport> RunAsync(Scope scope, byte[] start, HashSet<string> admitted,
        ReceiptSelection? receipts, SessionLog? log, CancellationToken caller)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(caller);
        lifetime.CancelAfter(TimeSpan.FromSeconds(15));
        var token = lifetime.Token;
        using var child = new Process { StartInfo = new ProcessStartInfo(executable)
        {
            UseShellExecute = false, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true
        } };
        if (log is not null)
        {
            child.StartInfo.ArgumentList.Add("--log-session");
            child.StartInfo.ArgumentList.Add(log.SessionId);
            child.StartInfo.ArgumentList.Add("--log-level");
            child.StartInfo.ArgumentList.Add(log.Minimum.ToString().ToLowerInvariant());
        }
        child.StartInfo.ArgumentList.Add("--serve");
        if (token.IsCancellationRequested)
        {
            caller.ThrowIfCancellationRequested();
            throw new TimeoutException("Operation worker deadline exceeded");
        }
        if (!child.Start()) throw new IOException("Worker did not start");
        using var registration = token.Register(() => Kill(child));
        // Process leaves explicitly accessed standard streams for its caller to close.
        using var stdin = child.StandardInput.BaseStream;
        using var stdout = child.StandardOutput.BaseStream;
        using var errorOutput = child.StandardError.BaseStream;
        int stderrFailed = 0;
        var stderr = DrainErrorAsync(errorOutput, token, log, () =>
        {
            Volatile.Write(ref stderrFailed, 1);
            lifetime.Cancel();
        });
        int failedExit = 0;
        async Task WatchExitAsync()
        {
            await child.WaitForExitAsync().ConfigureAwait(false);
            // A nonzero exit can never yield a usable report. A clean exit can
            // still have a complete terminal frame buffered in stdout.
            if (child.ExitCode != 0 && !token.IsCancellationRequested)
            {
                Volatile.Write(ref failedExit, 1);
                lifetime.Cancel();
            }
        }
        var exited = WatchExitAsync();
        try
        {
            await SendAsync(stdin, start, token).ConfigureAwait(false);
            var reader = new WorkerWire(stdout);
            var report = await ExchangeAsync(reader, stdin, scope, admitted, receipts, exited, token).ConfigureAwait(false);
            // Keep stdin open until the worker exits. Premature input EOF retires its live session.
            await exited.WaitAsync(token).ConfigureAwait(false);
            await stderr.WaitAsync(token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            if (child.ExitCode != 0) throw new InvalidDataException("Worker returned a nonzero exit code");
            return report;
        }
        catch (Exception) when (caller.IsCancellationRequested) { throw new OperationCanceledException(caller); }
        catch (Exception error) when (Volatile.Read(ref failedExit) != 0
            && error is OperationCanceledException or IOException && error is not InvalidDataException)
        { throw new InvalidDataException("Worker returned a nonzero exit code", error); }
        catch (Exception) when (lifetime.IsCancellationRequested && Volatile.Read(ref failedExit) == 0)
        {
            if (Volatile.Read(ref stderrFailed) != 0) await stderr.ConfigureAwait(false);
            throw new TimeoutException("Operation worker deadline exceeded");
        }
        finally
        {
            // Also fence abandoned handlers before releasing this host for another run.
            lifetime.Cancel();
            await exited.ConfigureAwait(false);
            stdin.Close();
            // Success already drained stderr. On failure, a descendant may still own
            // the writer. A retired drain cannot replace the primary protocol error.
            if (!stderr.IsCompletedSuccessfully) ObserveRetired(stderr);
        }
    }

    private static void Kill(Process child)
    {
        try { if (!child.HasExited) child.Kill(entireProcessTree: true); }
        catch (InvalidOperationException) when (child.HasExited) { }
    }

    private async Task DrainErrorAsync(Stream stderr, CancellationToken token, SessionLog? log, Action failed)
    {
        byte[] buffer = new byte[4096];
        var lines = log is null ? null : new SessionLog.Reader(log, registry);
        int count, total = 0;
        try
        {
            while ((count = await stderr.ReadAsync(buffer, token).ConfigureAwait(false)) != 0)
            {
                token.ThrowIfCancellationRequested();
                total += count;
                if (total > 128 * 1024) throw new InvalidDataException("Worker stderr exceeds the byte limit");
                lines?.Read(buffer.AsSpan(0, count));
            }
        }
        catch (Exception) when (!token.IsCancellationRequested) { failed(); throw; }
    }

    private async Task<OperationReport> ExchangeAsync(WorkerWire reader, Stream stdin, Scope scope,
        HashSet<string> admitted, ReceiptSelection? receipts, Task exited, CancellationToken token)
    {
        int delivered = 0;
        while (true)
        {
            var line = await reader.ReadFrameAsync(token).ConfigureAwait(false);
            using var frame = Parse(line);
            var root = frame.RootElement;
            if (Number(root, "agent_worker_version") != 4) throw new InvalidDataException("Unexpected worker version");
            switch (Text(root, "kind"))
            {
                case "request":
                    RequireDeclaredFields(root, "agent_worker_version", "kind", "challenge", "request");
                    if (line.Length > RequestLimit) throw new InvalidDataException("Worker request limit exceeded");
                    await DispatchAsync(reader, stdin, root, scope, delivered + 1, admitted, receipts, exited, token).ConfigureAwait(false);
                    delivered++;
                    break;
                case "report":
                    RequireDeclaredFields(root, "agent_worker_version", "kind", "report_json");
                    var report = ReadReport(Text(root, "report_json"), delivered);
                    await reader.RequireEndAsync(token).ConfigureAwait(false);
                    return report;
                case "error":
                    RequireDeclaredFields(root, "agent_worker_version", "kind", "error");
                    string message = Text(root, "error");
                    if (message.Length == 0 || Utf8.GetByteCount(message) > 1024) throw new InvalidDataException("Invalid worker error");
                    throw new InvalidDataException("Worker failed: " + message);
                default:
                    throw new InvalidDataException("Unknown worker frame");
            }
        }
    }

    private async Task DispatchAsync(WorkerWire reader, Stream stdin, JsonElement frame, Scope scope,
        int serial, HashSet<string> admitted, ReceiptSelection? receipts, Task exited, CancellationToken token)
    {
        var request = frame.GetProperty("request");
        RequireDeclaredFields(request, "transport_version", "window", "epoch", "session", "request_id", "budget_ms", "operation", "arguments");
        string challenge = Text(frame, "challenge");
        int budget = Number(request, "budget_ms");
        if (budget is < 1 or > 5000 || Number(request, "transport_version") != 1 || Number(request, "request_id") != serial
            || Text(request, "window") != scope.window || Text(request, "epoch") != scope.epoch || Text(request, "session") != scope.session
            || !reader.TryAcceptChallenge(challenge))
            throw new InvalidDataException("Foreign or malformed worker request");
        RequireScalarRequestSize(request);
        string name = Text(request, "operation");
        string capability = registry.CapabilityFor(name);
        using var action = CancellationTokenSource.CreateLinkedTokenSource(token);
        action.CancelAfter(budget);
        var actionToken = action.Token;
        var began = Stopwatch.GetTimestamp();
        // An extra stdout byte or EOF while the reply is pending retires this handler.
        // After sending the reply, let this same lookahead supply the next frame.
        var nextOutput = reader.PeekAsync(token);
        const string deadlineMessage = "Operation Effect deadline exceeded";
        bool Allows(string cap)
        {
            bool granted = admitted.Contains(cap) && CurrentGrants().Contains(cap);
            actionToken.ThrowIfCancellationRequested();
            if (Stopwatch.GetElapsedTime(began).TotalMilliseconds >= budget) throw new TimeoutException(deadlineMessage);
            return granted && !nextOutput.IsCompleted && !exited.IsCompleted;
        }
        Task<JsonElement>? operation = null;
        try
        {
            if (!Allows(capability)) throw new InvalidOperationException("Operation authority is unavailable");
            operation = registry.DispatchAsync(name, request.GetProperty("arguments").Clone(), Allows, actionToken);
            // A descendant can inherit stdout and keep it open after this worker exits.
            var ready = await Task.WhenAny(operation, nextOutput, exited).WaitAsync(actionToken).ConfigureAwait(false);
            if (ready == exited) throw new InvalidDataException("Worker exited before the reply");
            if (ready == nextOutput) throw new InvalidDataException("Worker wrote output or closed before the reply");
            var result = await operation.ConfigureAwait(false);
            byte[] reply = Encode(new { agent_worker_version = 4, kind = "reply", challenge,
                reply = new { transport_version = 1, scope.window, scope.epoch, scope.session,
                    request_id = serial, status = "ok", value = result, error = (string?)null } }, RequestLimit);
            if (!Allows(capability)) throw new InvalidOperationException("Operation authority was lost");
            await SendAsync(stdin, reply, actionToken).ConfigureAwait(false);
            receipts?.Record(name, serial, result);
        }
        catch (Exception error)
        {
            // A handler can finish after cancellation, and the read can fail during
            // process teardown. Observe both tasks without delaying retirement.
            if (operation is not null) ObserveRetired(operation);
            ObserveRetired(nextOutput);
            if (error is OperationContext.Interrupted reason && reason.Owner == actionToken
                && !actionToken.IsCancellationRequested && !nextOutput.IsCompleted && !exited.IsCompleted
                && Stopwatch.GetElapsedTime(began).TotalMilliseconds < budget)
                throw new OperationInterruptedException(scope.session, new(name, serial, reason.Code));
            if (error is OperationCanceledException && actionToken.IsCancellationRequested && !token.IsCancellationRequested)
                throw new TimeoutException(deadlineMessage, error);
            throw;
        }
        finally { action.Cancel(); }
        if (!await nextOutput.ConfigureAwait(false)) throw new EndOfStreamException("Worker closed before its report");
    }

    private static void ObserveRetired(Task task) =>
        _ = task.ContinueWith(static finished => { _ = finished.Exception; }, CancellationToken.None,
            TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);

    private static OperationReport ReadReport(string raw, int delivered)
    {
        if (Utf8.GetByteCount(raw) > 128 * 1024) throw new InvalidDataException("Oversized operation report");
        using var document = Parse(Utf8.GetBytes(raw));
        var report = document.RootElement;
        RequireDeclaredFields(report, "schema_version", "kind", "profile", "result", "effects", "fuel_remaining");
        int fuel = Number(report, "fuel_remaining");
        if (Number(report, "schema_version") != 1 || Text(report, "kind") != "operation_task_run" || Text(report, "profile") != Profile
            || Number(report, "effects") != delivered || fuel > 10_000) throw new InvalidDataException("Invalid operation report");
        var result = report.GetProperty("result");
        RequireDeclaredFields(result, "type", "value");
        string type = Text(result, "type");
        var value = result.GetProperty("value");
        OperationRegistry.ValidateWireValue(type, value);
        return new(type, value.Clone(), delivered, (ulong)fuel);
    }
}
