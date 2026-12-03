using System.Text;
using System.Text.Json;
using LeseLang.Operations;

// The Consumer apphost supplies controlled request timing and exit status.
// All domain examples use the real Rust compiler and VM.
internal static class ProtocolChecks
{
    public static async Task RunAsync()
    {
        await CheckBufferedFramesAsync();
        var worker = Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? "LeseLang.Consumer.exe" : "LeseLang.Consumer");
        await CheckEffectDeadlineAsync(worker);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var fenced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int calls = 0, commits = 0;
        var directory = Directory.CreateTempSubdirectory("lese-dotnet-peer-");
        string marker = Path.Combine(directory.FullName, "handler 已进入");
        try
        {
            var registry = new OperationRegistry([new OperationDefinition("peer.touch", new Dictionary<string, string>(),
                "none", "peer.write", async (_, context) =>
                {
                    Interlocked.Increment(ref calls);
                    File.WriteAllText(marker, "");
                    await release.Task;
                    try { context.Commit(() => Interlocked.Increment(ref commits)); }
                    finally { fenced.TrySetResult(); }
                    return null;
                })]);
            var host = new OperationHost(worker, registry, () => ["peer.write"]);
            var arguments = new Dictionary<string, string> { ["ready"] = marker };
            try { await ExpectFailure(host.ExecuteAsync("pending", arguments)); }
            finally { release.TrySetResult(); }
            await fenced.Task.WaitAsync(TimeSpan.FromSeconds(5));
            if (calls != 1 || commits != 0) throw new Exception("Early worker output reached a second or late handler");
            Console.WriteLine("Passed out-of-order worker request: no second invocation or late commit.");
            var clean = await host.ExecuteAsync("clean", arguments);
            if (clean.ResultType != "none" || clean.Effects != 0) throw new Exception("Wrong control report");
            await ExpectFailure(host.ExecuteAsync("nonzero", arguments));
            Console.WriteLine("Passed exit-status check: identical report accepted on clean exit and rejected on nonzero exit.");
        }
        finally { directory.Delete(true); }
    }

    private static async Task CheckEffectDeadlineAsync(string worker)
    {
        int commits = 0;
        var registry = new OperationRegistry([new OperationDefinition("peer.touch", new Dictionary<string, string>(),
            "none", "peer.write", async (_, context) =>
            {
                context.Commit(() => commits++);
                await Task.Delay(Timeout.InfiniteTimeSpan, context.CancellationToken);
                return null;
            })]);
        var host = new OperationHost(worker, registry, () => ["peer.write"]);
        var inputs = new Dictionary<string, string>();
        var run = host.ExecuteAsync("deadline", inputs);
        try
        {
            await run.WaitAsync(TimeSpan.FromSeconds(10));
            throw new Exception("Expected the Effect deadline to expire");
        }
        catch (TimeoutException) when (run.IsFaulted) { }
        var next = await host.ExecuteAsync("clean", inputs);
        if (commits != 1 || next.Effects != 0) throw new Exception("Deadline changed the committed state or prevented host reuse");
        Console.WriteLine("Passed Effect deadline: task faulted, one earlier commit retained, host available again.");
    }

    private static async Task CheckBufferedFramesAsync()
    {
        // The first pipe read contains a complete frame and part of the next.
        // Split the UTF-8 character across the 4096-byte refill boundary.
        const string first = "\"one\"\n";
        string second = "\"" + new string('a', 4094 - first.Length) + "測\"\n";
        using var input = new MemoryStream(Encoding.UTF8.GetBytes(first + second + "{}\n"));
        var reader = new WorkerWire(input);
        var previous = await reader.ReadFrameAsync(default);
        var lookahead = reader.PeekAsync(default);
        if (!lookahead.IsCompletedSuccessfully || !await lookahead) throw new Exception("Buffered lookahead lost a byte");
        using (var json = WorkerWire.Parse(await reader.ReadFrameAsync(default)))
        {
            if (json.RootElement.GetString() != second[1..^2]) throw new Exception("Fragmented UTF-8 frame changed");
        }
        if (!previous.Span.SequenceEqual("\"one\"\n"u8)) throw new Exception("Refill invalidated earlier frame");
        try
        {
            await reader.RequireEndAsync(default);
            throw new Exception("Accepted bytes following a terminal frame");
        }
        catch (InvalidDataException) { }
        await reader.ReadFrameAsync(default);
        await reader.RequireEndAsync(default);

        const int limit = 512 * 1024;
        var bytes = new byte[limit];
        bytes[^1] = (byte)'\n';
        using var boundary = new MemoryStream(bytes);
        var exact = await new WorkerWire(boundary).ReadFrameAsync(default);
        if (exact.Length != limit) throw new Exception("Failed to accept frame at limit including LF");
        bytes[^1] = (byte)' ';
        boundary.Position = 0;
        try
        {
            await new WorkerWire(boundary).ReadFrameAsync(default);
            throw new Exception("Accepted an unterminated frame at the byte limit");
        }
        catch (InvalidDataException) { }

        try
        {
            using var ignored = WorkerWire.Parse(new byte[] { (byte)'"', 0xff, (byte)'"' });
            throw new Exception("Accepted malformed UTF-8 inside a string");
        }
        catch (DecoderFallbackException) { }
    }

    private static async Task ExpectFailure(Task<OperationReport> pending)
    {
        try { await pending; }
        catch (InvalidDataException) { return; }
        throw new Exception("An invalid worker exchange delivered a report");
    }

    public static async Task<int> ServeAsync()
    {
        // The parent sends UTF-8 regardless of this machine's console code page.
        var utf8 = new UTF8Encoding(false, true);
        using var input = new StreamReader(Console.OpenStandardInput(), utf8, detectEncodingFromByteOrderMarks: false);
        using var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { NewLine = "\n", AutoFlush = true };
        using var start = JsonDocument.Parse(await input.ReadLineAsync() ?? throw new EndOfStreamException());
        var root = start.RootElement;
        string? source = root.GetProperty("source").GetString();
        Task Emit(object frame) => output.WriteLineAsync(JsonSerializer.Serialize(frame));
        if (source is "pending" or "deadline")
        {
            var scope = root.GetProperty("scope");
            async Task EmitRequest(int serial)
            {
                var request = new { transport_version = 1, window = scope.GetProperty("window"), epoch = scope.GetProperty("epoch"),
                    session = scope.GetProperty("session"), request_id = serial, budget_ms = source == "deadline" ? 250 : 5000,
                    operation = "peer.touch", arguments = new Dictionary<string, string>() };
                await Emit(new { agent_worker_version = 4, kind = "request", challenge = new string('a', 64), request });
            }
            await EmitRequest(1);
            if (source == "pending")
            {
                string ready = root.GetProperty("arguments").GetProperty("ready").GetString()!;
                while (!File.Exists(ready)) await Task.Delay(5);
                await EmitRequest(2);
            }
            await input.ReadLineAsync();
            return 0;
        }
        var report = new { schema_version = 1, kind = "operation_task_run", profile = "lese.operations",
            result = new { type = "none", value = (string?)null }, effects = 0, fuel_remaining = 9_999 };
        await Emit(new { agent_worker_version = 4, kind = "report", report_json = JsonSerializer.Serialize(report) });
        return source == "nonzero" ? 9 : 0;
    }
}
