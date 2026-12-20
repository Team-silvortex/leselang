# When a verified batch still has no answer

A progress counter can reach `12/12` before the application publishes its
selection. Two batches can look identical at that instant. One will name
a candidate, the other will report that none qualified. Preserve the
verified observation and show **awaiting evidence** until the application
can distinguish them.

These two independent Node examples use the existing Rust worker and the
public JavaScript Bridge. They live in the development checkout after
0.4.8. Follow [Build and run](node-agent-host.md#build-and-run), then run
either command from the repository root. Both use [synthetic application
records](../fixtures/application-operations/batch-evidence.json).

## Read a completed batch again

```sh
node consumer/javascript/agent/batch-observation.mjs
```

The [example](../consumer/javascript/agent/batch-observation.mjs) submits
one job with `jobs.submit` and closes the writer. The application finishes
the job and publishes progress. A separate reader calls `executeVerified`
on a registered text control. Each explicit read issues two Effects,
`gui.find` and `gui.observe`. The reader has no submit operation.

Both reads verify. The first returns `unknown` with `missing_selection`.
The application then publishes the selection for the same run and input.
The next read returns `feasible` with `["D2"]`. The service still has one
job and the submit handler has run once.

| What the application observes | What the view may show |
| --- | --- |
| Missing progress, a non-completed job or no decision field | `unknown`, no selection established |
| Completed count disagrees with the expected total, or a negative result names a candidate | `conflict`, evidence disagrees |
| Explicit `infeasible` with an empty list | No candidate qualified |
| Explicit `feasible` with distinct, nonempty IDs | The reported candidates |

The application defines these four states. The SDK checks the declared
read against the registered control and the before/after observations.
A control change after the worker replies can yield
`after_observation_mismatch`. The view returns that diagnostic with
`decision: null`. No outcome triggers an automatic retry or another write.

An owner may also withhold an incomplete publication. In that case
`refresh` rejects. Keep the read error separate from the verified
`unknown` result above. Neither establishes that no candidate qualified.

When adapting the example, call `select` with the run ID, input version
and expected total from the request. Have `current()` read progress and
selection from [one publication](guarded-jobs.md#read-related-fields-from-one-owner-revision).
Combining live progress with a selection captured when a control was created
can leave the UI indefinitely at `12/12` with no answer.

Call `clear()` on departure and `select` on every new visit, even to the
same run. Each refresh replaces the previous read token. A verified
reply for an older visit, input or refresh yields `stale_context` and
cannot render. The application supplies the read-only control and aborts
its signal on withdrawal of read authority.

## Attribute each row to a request

```sh
node consumer/javascript/agent/result-sources.mjs
```

Three requests contributed 2, 2 and 8 rows. Replace `j02` with a copy of
`j01` and both the total and all three counts still match. Swapping the
sources of `j01` and `j03` even preserves the set of job IDs.

The [reader](../consumer/javascript/agent/result-sources.mjs) takes a
snapshot ID, input version, expected total and **independently retained**
receipts mapping job IDs to requests. Deriving that map from the rows
under review would let the same mistake pass both checks. The owner
must establish and retain the mapping when work completes.

1. Validate the receipts before reading. Each job has one owner. This
   example caps the manifest at 64 jobs.
2. Grant only `reports.read`. Read [whole rows](guarded-jobs.md#read-a-directory-without-splitting-rows)
   from one immutable directory in pages of at most 4,096 UTF-8 bytes.
   Each row must match its expected `jobId`, `sourceRunId` and `inputVersion`.
3. Publish counts only after the exact set matches and the snapshot and
   grant are still current. Missing, repeated, extra, reassigned or
   wrong-version rows yield `complete: false` without totals. Cancellation,
   replacement or revocation stops the read and discards partial counts.

The application supplies a fresh snapshot ID on every replacement and
keeps the same local object for the lifetime of a snapshot. A remote owner
needs its own delivery check. These checks establish agreement with the
owner's records. The [recovery proof rules](recovery-proof.md) answer
separate questions about a goal or one specific request. The application
still decides how to evaluate its results.

[Observation tests](../consumer/javascript/agent/batch-evidence.test.mjs) ·
[Attribution tests](../consumer/javascript/agent/result-sources.test.mjs) ·
[Acceptance record](acceptance/javascript.md#2026-12-20--batch-observations-and-result-sources)
