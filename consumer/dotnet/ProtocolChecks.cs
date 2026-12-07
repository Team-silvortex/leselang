using System.Text;
using System.Text.Json;
using System.Diagnostics;
using LeseLang.Operations;

// The Consumer apphost supplies controlled request timing and exit status.
// All domain examples use the real Rust compiler and VM.
internal static class ProtocolChecks
{
    public static async Task RunAsync(string executable)
    {
        GuiPublicationChecks.CheckSuccessFuelBounds();
        CheckSessionChallenges();
        CheckScalarRequestSize();
        await CheckBufferedFramesAsync();
        await CheckWorkerPipesAsync(executable);
        var worker = Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? "LeseLang.Consumer.exe" : "LeseLang.Consumer");
        await CheckRetiredGuiBindingAsync(executable, worker);
        await CheckInheritedPipesAsync(worker);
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
            int attempt = 0;
            foreach (string source in new[] { "pending", "exit-with-open-pipes", "cancel-with-open-pipes" })
            {
                release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                fenced = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
                File.Delete(marker);
                using var cancel = new CancellationTokenSource();
                var pending = host.ExecuteAsync(source, arguments, cancel.Token);
                try
                {
                    if (source == "cancel-with-open-pipes")
                    {
                        using var setup = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                        while (!File.Exists(marker + ".holder")) await Task.Delay(5, setup.Token);
                        cancel.Cancel();
                        try { await pending; throw new Exception("Cancelled worker delivered a report"); }
                        catch (OperationCanceledException error) when (error.CancellationToken == cancel.Token) { }
                    }
                    else await ExpectFailure(pending);
                }
                finally { release.TrySetResult(); }
                await fenced.Task.WaitAsync(TimeSpan.FromSeconds(5));
                if (calls != ++attempt || commits != 0) throw new Exception($"{source} allowed a second or late write");
                Console.WriteLine($"Passed {source}: pending callback fenced, zero writes.");
            }
            // Observe the peer exit even before the first frame, independent of inherited stdout.
            await ExpectFailure(host.ExecuteAsync("exit-without-frame", arguments)).WaitAsync(TimeSpan.FromSeconds(5));
            Console.WriteLine("Passed nonzero worker exit before the first frame with inherited pipes.");
            await ExpectFailure(host.ExecuteAsync("exit-after-reply", arguments)).WaitAsync(TimeSpan.FromSeconds(5));
            if (calls != attempt + 1 || commits != 1 || !File.Exists(marker + ".reply"))
                throw new Exception("Worker exit after reply lost the committed write");
            Console.WriteLine("Passed nonzero worker exit before its report: one correlated reply, one retained write.");
            try { await host.ExecuteAsync("diagnostic", arguments); throw new Exception("Worker error delivered a report"); }
            catch (InvalidDataException error) when (error.Message.Contains("specific diagnostic", StringComparison.Ordinal)) { }
            var clean = await host.ExecuteAsync("clean", arguments);
            if (clean.ResultType != "none" || clean.Effects != 0) throw new Exception("Wrong control report");
            await ExpectFailure(host.ExecuteAsync("nonzero", arguments));
            Console.WriteLine("Passed exit-status check: identical report accepted on clean exit and rejected on nonzero exit.");
        }
        finally { directory.Delete(true); }
    }

    private static async Task CheckRetiredGuiBindingAsync(string executable, string peer)
    {
        var app = new GuiArticle(GuiFault.None, "", () => { });
        var inputs = JsonSerializer.SerializeToElement(new { });
        using var retired = new CancellationTokenSource();
        retired.Cancel();
        int reports = 0;
        foreach (var program in new[] { "fn main() = true", "fn main() = bind(ids: gui.list(), body: true)" })
        {
            try
            {
                await GuiWorker.RunAsync(executable, program, inputs, app.Dispatch, retired.Token);
                reports++;
            }
            catch (OperationCanceledException error) when (error.CancellationToken == retired.Token) { }
        }
        if (reports != 0 || app.Trace.Count != 0)
            throw new InvalidOperationException($"A retired GUI binding returned {reports} reports and dispatched {app.Trace.Count} operations.");

        var directory = Directory.CreateTempSubdirectory("lese-gui-binding-");
        using var binding = new CancellationTokenSource();
        string ready = Path.Combine(directory.FullName, "ready");
        Task run = GuiWorker.RunAsync(peer, "gui-wait-for-cancellation",
            JsonSerializer.SerializeToElement(new { ready }), app.Dispatch, binding.Token);
        try
        {
            using var setup = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            while (!File.Exists(ready))
            {
                if (run.IsCompleted)
                {
                    await run;
                    throw new InvalidOperationException("GUI peer returned before signalling readiness");
                }
                await Task.Delay(5, setup.Token);
            }
            binding.Cancel();
            try { await run.WaitAsync(TimeSpan.FromSeconds(5)); throw new Exception("Cancelled GUI peer returned a report"); }
            catch (OperationCanceledException error) when (error.CancellationToken == binding.Token) { }
        }
        finally
        {
            // Keep the setup/worker failure and reap the peer before removing its files.
            binding.Cancel();
            await run.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            directory.Delete(true);
        }
        if (app.Trace.Count != 0 || app.Edits != 0 || app.Clicks != 0)
            throw new InvalidOperationException("Cancelling an idle GUI session changed the article");
        Console.WriteLine("Passed retired GUI bindings: zero dispatches or reports before start and while waiting for a request.");
    }

    private static async Task CheckInheritedPipesAsync(string executable)
    {
        var start = new ProcessStartInfo(executable)
        {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        start.ArgumentList.Add("--serve");
        using var direct = Process.Start(start) ?? throw new IOException("Control peer did not start");
        using var input = direct.StandardInput;
        using var output = direct.StandardOutput;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        var token = timeout.Token;
        try
        {
            await input.WriteLineAsync("{\"source\":\"exit-without-frame\"}".AsMemory(), token);
            await input.FlushAsync(token);
            await direct.WaitForExitAsync(token);
            if (direct.ExitCode != 1) throw new InvalidDataException("Control peer exited unexpectedly");

            string challenge = Guid.NewGuid().ToString("N");
            await input.WriteLineAsync(challenge.AsMemory(), token);
            await input.FlushAsync(token);
            if (await output.ReadLineAsync(token) != "held " + challenge || await output.ReadLineAsync(token) is not null)
                throw new InvalidDataException("Pipe holder did not return the post-exit challenge and close stdout");
            Console.WriteLine("Passed pipe inheritance control: holder replied through original stdin/stdout after worker exit.");
        }
        finally
        {
            if (!direct.HasExited)
            {
                direct.Kill(entireProcessTree: true);
                await direct.WaitForExitAsync();
            }
        }
    }

    private static async Task CheckWorkerPipesAsync(string executable)
    {
        if (!Directory.Exists("/dev/fd")) return;
        var host = new Meter().Connect(executable);
        var inputs = new Dictionary<string, string>();
        var gui = new GuiArticle(GuiFault.None, "", () => { });
        var empty = JsonSerializer.SerializeToElement(inputs);
        async Task RunSessions()
        {
            await host.ExecuteAsync("fn main() = meter.read()", inputs);
            await ExpectFailure(host.ExecuteAsync("fn main() =", inputs));
            await GuiWorker.RunAsync(executable, "fn main() = true", empty, gui.Read);
        }

        await RunSessions();
        // Clear finalizers from earlier checks, then measure actual open handles
        // at task return without asking the GC to clean up the measured sessions.
        GC.Collect();
        GC.WaitForPendingFinalizers();
        int before = Directory.GetFileSystemEntries("/dev/fd").Length;
        for (int i = 0; i < 8; i++) await RunSessions();
        int after = Directory.GetFileSystemEntries("/dev/fd").Length;
        if (after > before + 4)
            throw new InvalidOperationException($"Completed worker sessions retained descriptors ({before} to {after}).");
        Console.WriteLine($"Passed worker pipe cleanup across 24 sessions ({before} to {after} descriptors).");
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

    private static void CheckSessionChallenges()
    {
        var reader = new WorkerWire(Stream.Null);
        string first = new('a', 64);
        if (!reader.TryAcceptChallenge(first) || !reader.TryAcceptChallenge(new string('b', 64)))
            throw new Exception("Distinct challenges should be admitted");
        if (reader.TryAcceptChallenge(first))
            throw new Exception("A repeated challenge was accepted by the same worker session");
        if (!new WorkerWire(Stream.Null).TryAcceptChallenge(first))
            throw new Exception("A challenge from an earlier session affected a fresh worker");
        if (reader.TryAcceptChallenge(new string('A', 64)) || reader.TryAcceptChallenge("00"))
            throw new Exception("Malformed challenge was admitted");
        for (int i = 2; i < 256; i++)
            if (!reader.TryAcceptChallenge(i.ToString("x64")))
                throw new Exception("Distinct challenge refused within the session request limit");
        if (reader.TryAcceptChallenge(new string('c', 64)))
            throw new Exception("The challenge history exceeded the session request limit");
    }

    private static void CheckScalarRequestSize()
    {
        const int limit = 32 * 1024;
        const string header = """{"transport_version":1,"window":"app","epoch":"open","session":"one","request_id":1,"budget_ms":5000,"operation":"samples.record","arguments":{""";
        var fields = Enumerable.Range(0, 7).Select(i => $"\"p{i}\":\"{new string('x', 4096)}\",");
        string prefix = header + string.Concat(fields) + "\"p7\":[\"文🦋/\\b\\f\\t\\n\\r\\u0001\\\"\\\\\",\"";
        const string suffix = "\"]}}";
        int padding = limit - Encoding.UTF8.GetByteCount(prefix + suffix);

        JsonDocument Request(int extraByte)
        {
            string compact = prefix + new string('y', padding + extraByte) + suffix;
            // Whitespace and alternative Unicode escapes describe the same strings.
            string formatted = compact.Replace("\":", "\" : ").Replace("文🦋", "\\u6587\\ud83e\\udd8b");
            return WorkerWire.Parse(Encoding.UTF8.GetBytes(formatted));
        }
        using var exact = Request(0);
        WorkerWire.RequireScalarRequestSize(exact.RootElement);
        using var above = Request(1);
        try
        {
            WorkerWire.RequireScalarRequestSize(above.RootElement);
            throw new Exception("A scalar request over the 32 KiB compact UTF-8 limit was accepted");
        }
        catch (InvalidDataException) { }
    }

    private static async Task CheckBufferedFramesAsync()
    {
        if (typeof(WorkerWire).Assembly != typeof(OperationHost).Assembly || !typeof(WorkerWire).IsPublic)
            throw new InvalidOperationException("Worker framing must come from the public LeseLang.Operations assembly");
        using (var fields = WorkerWire.Parse("""{"allowed":true,"extra":false}"""u8.ToArray()))
        {
            try
            {
                WorkerWire.Fields(fields.RootElement, "allowed", "allowed");
                throw new Exception("Duplicate expected fields admitted an undeclared worker field");
            }
            catch (InvalidDataException) { }
        }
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
        if (source == "gui-wait-for-cancellation")
        {
            File.WriteAllText(root.GetProperty("arguments").GetProperty("ready").GetString()!, "");
            await input.ReadLineAsync();
            return 0;
        }
        Task Emit(object frame) => output.WriteLineAsync(JsonSerializer.Serialize(frame));
        static void HoldPipes()
        {
            var holder = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false };
            holder.ArgumentList.Add("--hold-worker-pipes");
            using var peer = Process.Start(holder) ?? throw new IOException("Pipe holder did not start");
        }
        if (source == "exit-without-frame")
        {
            HoldPipes();
            return 1;
        }
        if (source == "diagnostic")
        {
            await Emit(new { agent_worker_version = 4, kind = "error", error = "specific diagnostic" });
            await input.ReadLineAsync();
            return 1;
        }
        if (source is "pending" or "deadline" or "exit-with-open-pipes" or "cancel-with-open-pipes" or "exit-after-reply")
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
            if (source == "exit-after-reply")
            {
                using var reply = JsonDocument.Parse(await input.ReadLineAsync() ?? throw new EndOfStreamException());
                if (reply.RootElement.GetProperty("kind").GetString() != "reply") return 2;
                File.WriteAllText(root.GetProperty("arguments").GetProperty("ready").GetString() + ".reply", "");
                HoldPipes();
                return 1;
            }
            if (source != "deadline")
            {
                string ready = root.GetProperty("arguments").GetProperty("ready").GetString()!;
                while (!File.Exists(ready)) await Task.Delay(5);
                if (source == "pending") await EmitRequest(2);
                else
                {
                    HoldPipes();
                    if (source == "exit-with-open-pipes") return 0;
                    File.WriteAllText(ready + ".holder", "");
                }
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
