# Protect a draft and track a submitted job

This reference covers a trusted application with an editable draft and a job
service that outlives its windows. The agent can inspect a submission control,
submit a human-confirmed value, and observe an individual job. The host owns
the draft, the decision to admit a mutation, the job executor, and the stored
result. An agent chooses whether to wait, ask the user, read again or stop.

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
[Joint Consumer regression](../consumer/javascript/agent/guarded-job.test.mjs)

## Read related fields from one owner revision

The reference `jobs.observe(receipt)` copies the receipt, status and result
from one job in a single owner read. A concurrent implementation can take the
same copy under its read lock, or read all three fields from one immutable
frame. Once copied, the fields describe one instant even if the job advances
before the reply arrives. The [readback test](../consumer/javascript/agent/receipt-jobs.test.mjs)
also covers a job finishing between the observation and its verification.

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

A host can publish a completed result once and give the reader a catalog
containing only `reports.summary()` and `reports.page(id, index)`. Both
require `reports.read`. The summary contains a host-issued snapshot ID,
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

The reader fetches the summary once and uses its ID for every numbered
read. For each program, the verifier compares the reported value with
the actual return from that run's owner callback. A page callback also
checks the requested snapshot and index. The reader keeps the parts
private until the byte count and digest match.
An expired snapshot, a missing or substituted page, or a cancelled read
discards the provisional result. The read catalog has no operation that
can regenerate the report. An application can keep its direct scalar
read for short results and use this pattern for larger ones.
[Owner and reader](../consumer/javascript/agent/report-pages.mjs) ·
[UTF-8 and interruption cases](../consumer/javascript/agent/report-pages.test.mjs)

Run the example with the locally built worker and Consumer dependencies.

```sh
node --test consumer/javascript/agent/report-pages.test.mjs
```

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
