# Protect a draft and track a submitted job

This reference covers a trusted application with an editable draft and a job
service that outlives its windows. The agent can inspect a submission control,
submit a human-confirmed value, and observe an individual job. The host owns
the draft, the decision to admit a mutation, the job executor, and the stored
result. An agent chooses whether to wait, ask the user, read again or stop.

For a different application taking over the read after the submitting
process exits, see [query-only delegation](host-delegation.md). It uses
these same submit, lookup and observation programs. If a different
request can reach the same target, [choose the recovery rule](recovery-proof.md)
before granting submission.

## Use one rule for the button, the observation and the write

The application registers `submit` as a button. Its `gui.observe` snapshot
exposes the host's reason in the existing `value` field and the decision in
`enabled`. These strings belong to this application's control contract.

| `value` | `enabled` | What the host knows |
| --- | --- | --- |
| `ready` | true | The current draft is confirmed and available for submission. |
| `draft_conflict` | false | A human is editing. The draft can differ from the confirmed value. |
| `busy` | false | This submission has already been handed off. Its receipt can be reconciled. |
| `stale_context` | false | The application retired the context that owned this draft. |

Manual input calls `edit(value)` on every edit, including a change back to
the original text. It marks the dependent button changed. Only a human
confirmation promotes the draft to the confirmed value in this example.
The Lese program below submits the revision it observed.

```lese
fn main() = bind(button: gui.find(name: "submit"), body:
  bind(state: gui.observe(target: button), body:
    choose(when: and(left: field(value: state, name: "enabled"),
                     right: eq(left: field(value: state, name: "value"), right: "ready")),
           then: gui.click(target: button, expected_revision: field(value: state, name: "revision")),
           otherwise: false)))
```

If the human starts editing between observe and click, the captured revision
is stale. If an already-invoked handler is suspended, its next
`context.commit` checks the revision and authority again. Inside that
synchronous commit the host checks the same application rule as the manual
submit button. A fresh read can return `draft_conflict` even when the old
click reported `stale_revision`. A successful click acknowledges the handoff.
[Registered form and read-only reason program](../consumer/javascript/agent/guarded-submit.mjs)

## Keep the intent and the receipt distinct

Before submitting, the application records an intent key for this confirmed
input. The job service issues its own receipt and associates the intent,
input and job in one commit. A GUI click can call this same application
method, or a scalar host can expose the following operations.

| Lese operation | Grant | Result |
| --- | --- | --- |
| `jobs.submit(key, value)` | `jobs.submit` | Host-issued receipt for the job |
| `jobs.lookup(key)` | `jobs.read` | Existing receipt, or an absent optional string (`null` on the wire) |
| `jobs.observe(receipt)` | `jobs.read` | A bounded JSON string with `receipt`, `status` and `result`, or an absent optional string |

The two independent Consumers compile these same programs. Each invocation
performs one Effect. An agent can run either read repeatedly under a read-only grant.

```lese
fn main(key: string) = jobs.lookup(key: key)
```

```lese
fn main(receipt: string) = jobs.observe(receipt: receipt)
```

For a confirmed successful write, keep the receipt and read its status.
For a lost or uncertain write reply, use the **original intent key** to look
up what committed. A missing receipt is an observation at the time of the
lookup. A new submission requires a separate caller decision. A duplicate identical intent maps
to its original receipt, and reusing its key with changed input is refused.
[Shared programs](../fixtures/application-operations/receipt-jobs.json) ·
[Rust embedding](../consumer/tests/receipt_jobs.rs) ·
[Node operation host](../consumer/javascript/agent/receipt-jobs.mjs)

For a multi-Effect program, [select verification receipts](operations-host-protocol.md#host-interruptions-and-verification-receipts)
to compare the saved version and submitted job with the displayed result.
These values are available only after successful execution. Keep the intent
key separately so that a new read-only grant can resolve a lost reply.

## Reopen with read authority and show the selected job

Closing a window retires its execution and grants. The application executor
can still advance the job from `queued` to `running` and store its terminal
state. On reopen the application authorizes the new window for `jobs.read`.
A receipt identifies a job. The application must also check that the current
principal may read that job, within the appropriate project or account.
The references demonstrate one application process and one principal. A
service supporting process restarts must durably associate the key and input
with the new job, and persist status and result under its receipt.

A verified read of `{"receipt":"…","status":"failed","result":null}` means
the host verified a **failed job**. The application clears the previous
output when the selection changes, checks the receipt on each snapshot and
only exposes a result for `succeeded`. The reference view also discards
replies after closure or after a newer read. If the service changes status
between reading and verifying, the window withholds the report and the caller
can request a fresh observation. The Node window checks its current grant
again before delivering verified data.
[Receipt-bound view](../consumer/javascript/agent/receipt-view.mjs) ·
[Joint Consumer regression](../consumer/javascript/tests/guarded-job.test.mjs)

## Read related fields from one owner revision

The reference `jobs.observe(receipt)` copies the receipt, status and result
from one job in a single owner read. A concurrent implementation can take the
same copy under its read lock, or read all three fields from one immutable
frame. Once copied, the fields describe one instant even if the job advances
before the reply arrives. The [readback test](../consumer/javascript/tests/receipt-jobs.test.mjs)
also covers a job finishing between the observation and its verification.

The [batch reader](batch-evidence.md#read-a-completed-batch-again)
handles a different case. The job has finished and the observation
verifies, but the application has yet to publish its selection.

For a host that exposes metadata through separate operations, the application
can declare a revision fence. This example catalog gives `records.revision`,
`records.title` and `records.source` the same `records.read` capability.
`key` is a string, the revision is a Lese `integer`, and both fields are strings.

```lese
fn main(key: string) =
  bind(r: records.revision(key: key), body:
    bind(title: records.title(key: key, revision: r), body:
      bind(source: records.source(key: key, revision: r), body:
        concat(left: title, right: concat(left: " — ", right: source)))))
```

The owner publishes all field changes and a fresh revision atomically. Each
field handler checks the live read grant and copies the requested field only
when the record and revision still match, in the same owner read. Revisions
must stay distinct for as long as a reader can retain them, including through
edits that restore an old value and deletion followed by reuse of a key.

Suppose the title was read at revision 7 and the source changes at revision 8.
The source handler rejects the request for revision 7, for example with
`stale_context`. The program stops before concatenation. The caller discards
the provisional title and decides whether to request a fresh read. A later
write that depends on these fields needs its own grant and must recheck the
expected revision when it commits.

## Read a completed report by snapshot and page

A host can publish a completed result once. The reference reader asks for its
manifest with `reports.summary()` and reads the first page of each session
with `reports.page(id, index)`. Each operation requires the current
`reports.read` grant. The summary contains a host-issued snapshot ID,
the number of pages, the total UTF-8 byte length and the SHA-256 of the
entire text. Pages are numbered from zero. Each page returns its original
text as an optional string, which leaves the full 4,096-byte scalar budget
available for content. Only complete UTF-8 characters go into a page.

```lese
fn main(id: string, index: string) = reports.page(id: id, index: index)
```

The reference retains one immutable snapshot and allows up to 64 pages.
Publishing a new report gives it a fresh ID even when its length matches
the previous one. Reading the expired ID returns an absent optional string.
Those retention and size limits belong to the example host.

The Node reader starts one session for the manifest, then reads up to eight
pages per session. For example, this program reads two pages.

```lese
fn main(id: string) =
  bind(p0: reports.page(id: id, index: "0"),
       body: reports.next(index: "1", previous: p0))
```

The application registers `reports.next` for the ID and page range of that
session. Each call requires `reports.read`. Before reading another page,
the handler checks the next index and compares `previous` with the exact
value the owner returned. The session verifier checks the Effect count and
compares the terminal result with the last owner value. Page text travels
back across the worker boundary once for each continuation. Set
`pagesPerSession: 1` in `openReportReader` to use a fresh worker for every
page. The supported range is 1–8. All pages in one session share the Node
worker's 15-second deadline. A host with slow reads can choose a smaller
batch size.

The reader keeps all parts private until the byte count and SHA-256 match
the original manifest and the delivery grant is still live. A missing or
substituted page, an expired snapshot, cancellation or revocation stops the
read. The caller receives no partial body, and the reader does not restart
at a newer manifest. A 64-page snapshot takes nine sessions at the default
of eight pages per session and still requires 65 separately authorized
Effects. The application chooses how to respond to a failed read.
[Owner and reader](../consumer/javascript/agent/report-pages.mjs) ·
[UTF-8 and verification cases](../consumer/javascript/tests/report-pages.test.mjs) ·
[Concurrent reads and interruptions](../consumer/javascript/tests/report-page-batch.test.mjs)

Run the example with the locally built worker and Consumer dependencies.

```sh
node --test consumer/javascript/tests/report-pages.test.mjs consumer/javascript/tests/report-page-batch.test.mjs
```

### Pass a GUI snapshot to the reader

The [handoff example](../consumer/javascript/tests/report-handoff.test.mjs)
in the 0.5.1 Consumer
registers a read-only control named `report`. Its value is the immutable
ID issued at publication. The GUI program uses `gui.find` and `gui.observe`.
The application compares its result and control snapshots with the owner
before passing the ID to the scalar reader. The ID selects content. Reading
it still requires a separate live `reports.read` grant.

```js
async function showReport(store, grants, signal, isCurrent, render) {
  const snapshotId = await observeSnapshot(store);
  if (isCurrent() !== true || signal.aborted) return;
  const reader = openReportReader(store, { grants });
  function mayDisplay() {
    signal.throwIfAborted();
    const allowed = grants();
    signal.throwIfAborted();
    return Array.isArray(allowed) && allowed.includes("reports.read") && isCurrent() === true;
  }
  let body;
  try {
    body = await reader.read(signal, { snapshotId });
    if (!mayDisplay()) return;
    const latestId = store.summary()?.id;
    signal.throwIfAborted();
    if (latestId !== snapshotId || !mayDisplay()) return;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    reader.close();
  }
  if (!signal.aborted) render(body);
}
```

Here `isCurrent` and `grants` synchronously read the application's current
state. A completed read crosses one more `await` before display. Check the
[original visit](node-agent-host.md#when-the-user-leaves-and-comes-back)
and grant again around the owner's last lookup. Keep the render synchronous.
If the UI queues a render, repeat those checks in the queued callback.
Create a fresh `AbortController` per visit. Pass its signal to `showReport`
and call `abort()` on departure. Pass the same selection to
`readProfiled(signal, { snapshotId })` for session counters. Omitting the
selection asks for the current manifest at the start of that read.

The reader copies the ID before waiting. A different manifest stops the
read with `snapshot_expired` before page zero, even if the bytes match.
The final check reads the owner's in-memory ID synchronously. It covers an
empty body and replacement during the last page without another worker
session. The reader checks `reports.read` on both sides of that final
owner call. If the visit ends during a directory, manifest or page read,
compare the rejection with `signal.reason` to recognize the cancellation.
This also works if the final owner check throws while closing the view.
While the visit is live, a failed final check keeps its own error.
A remote store needs its own authoritative check at delivery.
On expiry or cancellation discard the pending result. Never append a new
snapshot to old pages or replay the job that produced them.

```sh
node --test consumer/javascript/tests/report-handoff.test.mjs
```

## Read a directory without splitting rows

Use [`readDirectoryPage`](../consumer/javascript/agent/report-pages.mjs)
when a path and its complete list of indices must travel together. The
reference host declares one read-only operation, `reports.directory`.
It returns a JSON string containing `id`, `offset`, `rows` and
`nextOffset`. These are application fields. The worker sees a normal
scalar string.

```js
const page = JSON.parse(await readDirectoryPage(current, id, 0, signal, { grants }));
```

The application supplies `current()`, which returns the same immutable
snapshot object until replacement. Give each snapshot a fresh ID and
validate its rows as plain JSON before publication. The example uses
`{ path, indices }` rows. Keep large integer identifiers as decimal strings.

The reader budgets the entire UTF-8 serialization, including JSON escaping,
separators and the cursor. If only a prefix fits, `nextOffset` points to
the first unread row. A caller can request it explicitly with the same
snapshot ID and a live `reports.read` grant. Only `null` marks completion.
An empty directory has one terminal page at offset zero.

| Observation | What the caller can conclude |
| --- | --- |
| `row_too_large` | The first requested row cannot fit intact. Repeating the offset with fewer rows cannot help. A host can expose a smaller summary or a separate index page under the same snapshot. |
| `invalid_offset` | The requested position falls outside this snapshot. |
| `snapshot_changed` | The owner retired the requested snapshot before the handler read its rows. Discard the unfinished assembly. |
| `unverified_directory` | The verifier could not match the page and its original publication. |
| `snapshot_expired` | The owner replaced the publication after verification, even if the new object bears the same ID. |
| `directory_read_withheld` | The owner withdrew `reports.read` before delivery. |

The first three codes are local [host interruptions](application-operations.md#identify-a-host-interruption).
Do not treat a refusal as an empty result. The complete [directory tests](../consumer/javascript/tests/report-directory.test.mjs)
include exact 4,096- and 4,097-byte pages and replacement after verification.
The reader checks the live grant, compares the original object with
`current()` and checks the grant again before returning the page. These are
local checks. They request no extra page and start no worker. Cancellation
preserves the caller's abort reason. After `await`, check the visit,
`reports.read` and the publication again before displaying the rows.
For a queued update, perform that check when the update runs, as in the
[report display example](#pass-a-gui-snapshot-to-the-reader).
For rows from several requests, [check each job against the owner's
receipts](batch-evidence.md#attribute-each-row-to-a-request) before
showing totals.

## Run the reference

With the [Consumer prerequisites](../scripts/README.md) installed, run
these checks from the repository root.

```sh
sh scripts/check.sh node-consumer
cargo test --locked --offline --profile lean --manifest-path consumer/Cargo.toml --test receipt_jobs
node consumer/javascript/browser/receipt-job-acceptance.mjs
```

The last command uses an isolated headless Chrome profile and the worker
built by `node-consumer`. The host fixture controls job completion so the
editing, close, reauthorization and failure cases are reproducible.
