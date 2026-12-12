using System.Collections.Concurrent;
using System.Globalization;
using System.Text.Json;
using LeseLang.Operations;

internal static class OperationEvidenceChecks
{
    private static readonly JsonSerializerOptions Output = new() { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };

    public static async Task RunAsync(string executable)
    {
        using var stream = typeof(OperationEvidenceChecks).Assembly.GetManifestResourceStream("operation-evidence.json")
            ?? throw new InvalidOperationException("Missing operation evidence vectors");
        using var document = await JsonDocument.ParseAsync(stream);
        var fixture = document.RootElement;
        if (fixture.GetProperty("schema_version").GetInt32() != 1) throw new InvalidDataException("Unsupported evidence schema");
        var remaining = new HashSet<string>(["verified", "stale-result", "switch-before-save",
            "lost-save-reply", "switch-before-submit", "ordinary-failure"]);
        foreach (var sample in fixture.GetProperty("cases").EnumerateArray())
        {
            string id = sample.GetProperty("id").GetString()!;
            if (!remaining.Remove(id)) throw new InvalidDataException($"Unexpected or repeated evidence vector {id}");
            var observed = await RunCaseAsync(executable, fixture, sample.GetProperty("mode").GetString()!);
            if (!JsonElement.DeepEquals(observed, sample.GetProperty("expected")))
                throw new InvalidOperationException($"Operation evidence mismatch for {id}: {observed}");
            Console.WriteLine("LESE_OPERATION_EVIDENCE " + JsonSerializer.Serialize(new { id, observed }));
        }
        if (remaining.Count != 0) throw new InvalidDataException("Missing operation evidence cases");
        await CheckReceiptSelectionAsync(executable);
        await CheckInterruptionAsync(executable);
        await CheckInterruptDuringPolicyAsync(executable);
    }

    private static async Task CheckInterruptDuringPolicyAsync(string executable)
    {
        OperationContext? pending = null;
        int writes = 0;
        var registry = new OperationRegistry([
            new("meter.touch", new Dictionary<string, string>(), "integer", "meter.write", (_, context) =>
            {
                pending = context;
                context.Commit(() => writes++);
                return ValueTask.FromResult<object?>(1UL);
            })
        ]);
        var host = new OperationHost(executable, registry, () =>
        {
            try { pending?.Interrupt("context_changed"); }
            catch (InvalidOperationException) { }
            return ["meter.write"];
        });
        try { await host.ExecuteAsync("fn main() = meter.touch()", new Dictionary<string, string>()); }
        catch (InvalidOperationException) when (pending is not null)
        {
            if (writes != 0) throw new InvalidOperationException($"Caught policy interruption allowed {writes} writes.");
            return;
        }
        throw new InvalidOperationException("Interrupted commit produced a report");
    }

    private static async Task CheckInterruptionAsync(string executable)
    {
        const string source = "fn main() = meter.touch()";
        var args = new Dictionary<string, string>();
        OperationContext? retained = null;
        InvalidOperationException? replay = null;
        string code = "context_changed";
        int writes = 0;
        bool replaying = false;
        using var cancel = new CancellationTokenSource();
        var registry = new OperationRegistry([
            new("meter.touch", new Dictionary<string, string>(), "integer", "meter.write", (_, context) =>
            {
                retained = context;
                if (replaying) throw replay!;
                if (code == "cancel") cancel.Cancel();
                try { context.Interrupt(code); }
                catch (InvalidOperationException e) { replay = e; throw; }
                context.Commit(() => writes++);
                return ValueTask.FromResult<object?>(1UL);
            })
        ]);
        var host = new OperationHost(executable, registry, () => ["meter.write"]);
        OperationInterruptedException? previous = null;
        try { await host.ExecuteAsync(source, args); }
        catch (OperationInterruptedException error)
        {
            if (error.Interruption != new OperationInterruption("meter.touch", 1, code)
                || error.Message.Contains(code, StringComparison.Ordinal)) throw;
            previous = error;
        }
        if (previous is null || replay is null || retained is null) throw new InvalidOperationException("Missing declared interruption");
        try { retained.Commit(() => writes++); }
        catch (InvalidOperationException) { }
        replaying = true;
        foreach (var saved in new[] { replay, previous })
        {
            replay = saved;
            try { await host.ExecuteAsync(source, args); }
            catch (InvalidOperationException error) when (error is not OperationInterruptedException) { continue; }
            throw new InvalidOperationException("Replayed interruption accepted");
        }
        replaying = false;
        foreach (string invalid in new[] { "", "a.b", "fn", "_lese_private", "字段", new string('a', 65) })
        {
            code = invalid;
            try { await host.ExecuteAsync(source, args); }
            catch (ArgumentException) { continue; }
            throw new InvalidOperationException("Invalid interruption accepted");
        }
        code = "cancel";
        try { await host.ExecuteAsync(source, args, cancel.Token); }
        catch (OperationCanceledException error) when (error.CancellationToken == cancel.Token && writes == 0) { return; }
        throw new InvalidOperationException("Cancellation was lost or a closed handler committed");
    }

    private static async Task CheckReceiptSelectionAsync(string executable)
    {
        const string program = "fn main() = bind(added: meter.add(amount: 1), body: meter.read())";
        var requested = new[] { "meter.read" };
        int writes = 0;
        var registry = new OperationRegistry([
            new("meter.add", new Dictionary<string, string> { ["amount"] = "integer" }, "integer", "meter.write", (_, context) =>
            {
                requested[0] = "meter.add";
                context.Commit(() => writes++);
                return ValueTask.FromResult<object?>((ulong)writes);
            }),
            new("meter.read", new Dictionary<string, string>(), "integer", "meter.read",
                (_, _) => ValueTask.FromResult<object?>((ulong)writes)),
            new("meter.ready", new Dictionary<string, string>(), "boolean", "meter.read",
                (_, _) => ValueTask.FromResult<object?>(true))
        ]);
        var host = new OperationHost(executable, registry, () => ["meter.write", "meter.read"]);
        var inputs = new Dictionary<string, string>();
        foreach (string[] invalid in new string[][] { ["meter.unknown"], ["meter.add", "meter.add"], ["meter.ready"] })
        {
            try { await host.ExecuteVerifiedAsync(program, inputs, invalid, (_, _) => true); }
            catch (ArgumentException) { continue; }
            throw new InvalidOperationException("Invalid receipt selection was admitted");
        }
        bool verified = await host.ExecuteVerifiedAsync(program, inputs, requested, (_, receipts) =>
            receipts is [OperationReceipt("meter.read", 2, "1")] && receipts is not IList<OperationReceipt> { IsReadOnly: false });
        if (!verified || writes != 1) throw new InvalidOperationException("Receipt selection or request serial changed");

        using var cancel = new CancellationTokenSource();
        try
        {
            await host.ExecuteVerifiedAsync(program, inputs, [], (_, receipts) =>
            {
                if (receipts.Count != 0) throw new InvalidOperationException("Empty receipt selection returned data");
                cancel.Cancel();
                return true;
            }, cancel.Token);
        }
        catch (OperationCanceledException error) when (error.CancellationToken == cancel.Token && writes == 2) { return; }
        throw new InvalidOperationException("Cancelled verification published a result");
    }

    private sealed record Job(string Id, ulong Version, string Result);

    private static string[] Strings(JsonElement item, string name) =>
        item.GetProperty(name).EnumerateArray().Select(s => s.GetString()!).ToArray();

    private static async Task<JsonElement> RunCaseAsync(string executable, JsonElement fixture, string mode)
    {
        var previous = fixture.GetProperty("previous");
        var current = fixture.GetProperty("current");
        string oldJob = previous.GetProperty("job").GetString()!;
        string newJob = current.GetProperty("job").GetString()!;
        ulong version = ulong.Parse(previous.GetProperty("version").GetString()!, CultureInfo.InvariantCulture);
        Dictionary<string, Job> jobs = new() { [oldJob] = new(oldJob, version, previous.GetProperty("result").GetString()!) };
        Dictionary<string, string> saved = new();
        Job? selected = null;
        int writes = 0, opens = 0, lookups = 0;
        var registry = new OperationRegistry([
            new("documents.save", new Dictionary<string, string> { ["key"] = "string" }, "integer", "documents.write", (args, context) =>
            {
                if (mode == "interrupt_before_save") context.Interrupt("context_changed");
                context.Commit(() =>
                {
                    writes++;
                    saved.Add((string)args["key"]!, (++version).ToString(CultureInfo.InvariantCulture));
                });
                if (mode == "interrupt_after_save") context.Interrupt("save_unconfirmed");
                if (mode == "fail_after_save") throw new InvalidOperationException("context_changed");
                return ValueTask.FromResult<object?>(version);
            }),
            new("jobs.submit", new Dictionary<string, string> { ["version"] = "integer" }, "string", "jobs.write", (args, context) =>
            {
                if (mode == "interrupt_before_submit") context.Interrupt("context_changed");
                context.Commit(() => jobs.Add(newJob, new(newJob, (ulong)args["version"]!, current.GetProperty("result").GetString()!)));
                return ValueTask.FromResult<object?>(newJob);
            }),
            new("jobs.open", new Dictionary<string, string> { ["job"] = "string" }, "string", "jobs.read", (args, _) =>
            {
                opens++;
                selected = jobs[mode == "open_previous" ? oldJob : (string)args["job"]!];
                return ValueTask.FromResult<object?>(selected.Result);
            }),
            new("documents.lookup", new Dictionary<string, string> { ["key"] = "string" }, "optional_string", "documents.read", (args, _) =>
            {
                lookups++;
                return ValueTask.FromResult<object?>(saved.GetValueOrDefault((string)args["key"]!));
            })
        ]);
        if (!JsonElement.DeepEquals(registry.Describe(), fixture.GetProperty("operations")))
            throw new InvalidDataException("Unexpected application declarations");
        var arguments = fixture.GetProperty("arguments").EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetString()!);
        var grants = Strings(fixture, "grants");
        var host = new OperationHost(executable, registry, () => grants);
        var logs = new ConcurrentQueue<string>();
        var log = new SessionLog("evidence", LogLevel.Debug, record => logs.Enqueue(record.GetRawText()));
        string outcome = "failed";
        string? result = null, lookupResult = null;
        OperationInterruption? interruption = null;
        IReadOnlyList<OperationReceipt>? receipts = null, lookupReceipts = null;
        try
        {
            bool verified = await host.ExecuteVerifiedAsync(fixture.GetProperty("source").GetString()!, arguments,
                Strings(fixture, "receipt_operations"), (report, values) =>
                {
                    receipts = values;
                    result = report.Result.GetString();
                    return report.Effects == 3 && selected is not null && selected.Result == result
                        && values is [OperationReceipt("documents.save", 1, var savedId), OperationReceipt("jobs.submit", 2, var jobId)]
                        && savedId == selected.Version.ToString(CultureInfo.InvariantCulture) && jobId == selected.Id;
                }, log: log);
            outcome = verified ? "verified" : "verification_failed";
        }
        catch (OperationInterruptedException error) { interruption = error.Interruption; }
        catch (InvalidOperationException error) when (mode == "fail_after_save" && error.Message == "context_changed") { }
        if (lookups != 0) throw new InvalidOperationException("Unexpected automatic receipt lookup");
        var recovery = fixture.GetProperty("recovery");
        grants = Strings(recovery, "grants");
        bool confirmed = await host.ExecuteVerifiedAsync(recovery.GetProperty("source").GetString()!, arguments,
            Strings(recovery, "receipt_operations"), (report, values) =>
            {
                lookupReceipts = values;
                lookupResult = report.Result.GetString();
                return report.Effects == 2 && lookupResult == saved.GetValueOrDefault(arguments["key"]);
            }, log: log);
        if (!confirmed || lookups != 2)
            throw new InvalidOperationException("Receipt recovery failed");
        var privateFields = new[] { "context_changed", "save_unconfirmed", "request_id", "receipts", arguments["key"],
            current.GetProperty("version").GetString()!, newJob, oldJob };
        if (logs.IsEmpty || logs.Any(line => privateFields.Any(line.Contains)))
            throw new InvalidOperationException("Session log omitted metadata or exposed application evidence");
        return JsonSerializer.SerializeToElement(new
        {
            outcome, result, receipts, interruption, writes, jobs = jobs.Count - 1, opens, selectedJob = selected?.Id,
            lookupReceipts, lookupResult
        }, Output);
    }
}
