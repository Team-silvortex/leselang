using System.Globalization;
using System.Text.Json;
using LeseLang.Operations;

internal static partial class LostReplyChecks
{
    private static async Task CheckInterruption(string executable, string relay, JsonElement fixture, JsonElement sample)
    {
        string id = sample.GetProperty("id").GetString()!;
        string key = sample.GetProperty("key").GetString()!;
        bool cancel = id.StartsWith("cancel-", StringComparison.Ordinal);
        bool committedFirst = id.EndsWith("-after-commit", StringComparison.Ordinal);
        ulong initial = ulong.Parse(fixture.GetProperty("initial_balance").GetString()!, CultureInfo.InvariantCulture);
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var returned = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var readEntered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var readRelease = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        using var cancellation = new CancellationTokenSource();
        var directory = Directory.CreateTempSubdirectory("lese-worker-exit-");
        string gate = Path.Combine(directory.FullName, "handler-ready");
        string witness = Path.Combine(directory.FullName, "exit-witness");
        string? previousGate = Environment.GetEnvironmentVariable("LESE_TEST_EXIT_GATE");
        string? previousWitness = Environment.GetEnvironmentVariable("LESE_TEST_CUT_LOG");
        var wait = TimeSpan.FromSeconds(10);
        var ledger = new Ledger(initial, false, async write =>
        {
            ulong result = committedFirst ? write() : checked(initial + 1);
            entered.SetResult();
            await release.Task;
            try
            {
                if (!committedFirst) result = write();
            }
            catch (Exception error) when (error is OperationCanceledException or InvalidOperationException)
            {
                // A refused late commit may still be followed by a valid handler return value.
            }
            finally { returned.SetResult(); }
            return result;
        });
        bool readOnly = false;
        var host = new OperationHost(cancel ? executable : relay, ledger.Registry,
            () => readOnly ? ["ledger.lookup"] : ["ledger.write", "ledger.read"]);
        var reader = cancel ? host : new OperationHost(executable, ledger.Registry, () => ["ledger.lookup"]);
        try
        {
            if (!cancel)
            {
                File.WriteAllText(witness, "");
                Environment.SetEnvironmentVariable("LESE_TEST_CUT_LOG", witness);
                Environment.SetEnvironmentVariable("LESE_TEST_EXIT_GATE", gate);
            }
            var run = host.ExecuteAsync(fixture.GetProperty("write_source").GetString()!,
                new Dictionary<string, string> { ["key"] = key }, cancellation.Token);
            if (await Task.WhenAny(entered.Task, run).WaitAsync(wait) == run)
            {
                await run;
                throw new InvalidOperationException($"{id}: worker finished before entering the write");
            }
            await entered.Task.WaitAsync(wait);
            // Let the relay exit only after this check has observed handler entry.
            if (cancel) cancellation.Cancel();
            else File.WriteAllText(gate, "");
            string outcome;
            try
            {
                await run.WaitAsync(wait);
                throw new InvalidOperationException($"{id}: unexpected run report");
            }
            catch (OperationCanceledException error) when (cancel && error.CancellationToken == cancellation.Token)
            { outcome = "cancelled"; }
            catch (Exception error) when (!cancel && error is InvalidDataException or EndOfStreamException)
            {
                if (!(await File.ReadAllLinesAsync(witness)).SequenceEqual([$"lese-test-cut {id}"])) throw;
                outcome = "failed";
            }

            readOnly = true;
            string lookupSource = fixture.GetProperty("lookup_source").GetString()!;
            string unknownKey = fixture.GetProperty("unknown_key").GetString()!;
            string? receipt = await Lookup(reader, lookupSource, key);
            string? unknown = await Lookup(reader, lookupSource, unknownKey);
            CheckEvidence(receipt, unknown);

            // Deliver the abandoned handler's reply while a fresh worker awaits its own lookup.
            ledger.BeforeLookup = () => { readEntered.TrySetResult(); return readRelease.Task; };
            var pendingRead = Lookup(reader, lookupSource, key);
            if (await Task.WhenAny(pendingRead, readEntered.Task).WaitAsync(wait) == pendingRead)
                throw new InvalidOperationException($"{id}: fresh lookup completed before its handler", pendingRead.Exception);
            release.SetResult();
            await returned.Task.WaitAsync(wait);
            readRelease.SetResult();
            var observed = CheckEvidence(await pendingRead, await Lookup(reader, lookupSource, unknownKey));
            if (!ledger.LookupKeys.SequenceEqual([key, unknownKey, key, unknownKey]))
                throw new InvalidOperationException($"{id}: unexpected ledger lookups");
            Console.WriteLine("LESE_INTERRUPTION " + JsonSerializer.Serialize(new { id, observed }));

            JsonElement CheckEvidence(string? knownReceipt, string? unknownReceipt)
            {
                var observed = JsonSerializer.SerializeToElement(new { outcome, run_report = false, add_calls = ledger.AddCalls,
                    committed_writes = ledger.CommittedWrites, tail_reads = ledger.TailReads, lookup_receipt = knownReceipt,
                    unknown_receipt = unknownReceipt, balance = ledger.Balance.ToString(CultureInfo.InvariantCulture) });
                if (!JsonElement.DeepEquals(observed, sample.GetProperty("expected")))
                    throw new InvalidOperationException($"{id}: {observed}");
                return observed;
            }
        }
        finally
        {
            cancellation.Cancel();
            release.TrySetResult();
            readRelease.TrySetResult();
            if (!cancel)
            {
                Environment.SetEnvironmentVariable("LESE_TEST_CUT_LOG", previousWitness);
                Environment.SetEnvironmentVariable("LESE_TEST_EXIT_GATE", previousGate);
            }
            directory.Delete(true);
        }
    }
}
