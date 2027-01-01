# JavaScript And Tauri Acceptance Records

These dated records retain their original application, platform, source and test
scope. Historical counts describe the named milestone, not the current suite.
Follow the linked source guides for current setup and contracts; see the
[acceptance index](README.md) for other components. Paths under `target/` identify
local ignored evidence and are not distributed artifacts. References within a
record to “this guide” or “above” retain the context of its linked source guide.

## 2027-01-01 — Node verification signal allocation

The [snapshot run](#2027-01-01--node-snapshot-isolation) attributed
23,175 bytes per completed review to Node's cancellation machinery.
We installed that run's final SDK as A (`40fdc2f63107`) and the current
SDK as B (`c9821347db94`). These are SHA-256 prefixes for
two local 0.5.2 tarballs on `a39eaab`. Both used Release worker
`7787c763a074`, sequential v2, macOS 27.0.1 arm64, Apple M2 and Node
24.6.0. The [stock](../../consumer/javascript/agent/stock-tasks.mjs)
and [review](../../consumer/javascript/agent/review-tasks.mjs)
applications were unchanged.

### Where the bytes went

For each task and SDK, four fresh processes warmed up for 256 calls
and then ran 2,048 calls each. V8 sampled allocations, including
collected objects, at a mean interval of 2,048 bytes. Each sample
under the Node abort controller belongs to one stage. Rows and totals
are independent medians, so rounded rows need not sum to the total.

| Complete review, estimated bytes per call | A | B |
| --- | ---: | ---: |
| Join caller, retirement and timeout for three Effects | 12,911 | 13,090 |
| Create the three timeout signals | 3,357 | 3,319 |
| Join caller and host lifetime for verification | 3,224 | 0 |
| Materialize parent signals | 944 | 940 |
| Retire the attempt | 2,423 | 2,477 |
| Close the host, amortized | 126 | 1 |
| Other abort controller samples | 327 | 184 |
| **Cancellation total** | **23,298** | **19,995** |

In A, 7,280 bytes of the three Effect joins were in Web IDL argument
handling. Creating the cancellation reason (818 bytes) and attaching
and detaching the transport listener (512 and 242 bytes) were outside
the total. An isolated two-source relay changed the order of abort
notifications. The carrier would see three live signals at entry and
Effect listeners would run before its cancellation handler finished.
We kept the native three-source join and the original per-Effect budget.

A separate run measured total allocation from V8 GC counters, including
driver and application work. Each of the 16 paired differences was
negative. The counters measure bytes allocated over time. They include
verification work outside Node's abort controller. For completed
reviews, the separate verification callback and evidence preparation
samples increased from 792 to 1,438 bytes.

| Task | Effects | Cancellation A → B, bytes | Total A → B, bytes | Total change |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 1 | 5,314 → 1,459 | 49,039 → 45,890 | −6.4% |
| Reserve stock | 2 | 5,324 → 1,522 | 63,030 → 59,823 | −5.1% |
| Read review | 1 | 11,515 → 8,043 | 88,492 → 85,791 | −3.1% |
| Complete review | 3 | 23,298 → 19,995 | 125,913 → 123,137 | −2.2% |

### When the verifier reads its signal

The [task host](../../packages/javascript/src/node/task-host.ts)
owns its session and cancels an active task before closing. It can
therefore join the session and host lifetime on the first read of
`evidence.signal`, even if both have ended. An independently owned
caller can close the host first and cancel later. The public
[operation host](../../packages/javascript/src/node/operation-host.ts)
still joins eagerly so that the original reason wins.

An unconditional getter added 629 bytes per complete review when the
verifier read the signal and 761 bytes when it first read it after
return. B remembers only the last successfully verified task ID and
whether its verifier needed the signal. A read on old evidence cannot
replace a newer hint. Once a task needs the signal, repeat verifications
for that task join eagerly until another task verifies. An occasional
reader may thus give up the savings on later calls. No permission,
signal or evidence is reused.

With a read on every call, median total allocation went from 125,951
to 126,010 bytes during verification and from 125,948 to 126,049 bytes
with a first read after return. Those increases of 59 and 101 bytes
include the initial read and the cost of tracking demand. They are
separate from the four default workloads above.

### CPU and elapsed time for inventory and review

Each of 16 sets rotated four independent Node processes, with one
active installation at a time. D repeated A and C repeated B. Each
worker ran 64 calls. Each task had 32 worker lifetimes per set.
The steady comparison pairs calls 3 through 63 by position, giving
31,232 pairs per task. One run measured Node main-thread CPU and a
separate run measured elapsed time without CPU probes. Brackets give
95% intervals from 10,000 resamples of whole sets.

| Task | Median CPU B − A, µs | CPU C − D, µs | Median elapsed B − A, µs | Elapsed C − D, µs |
| --- | ---: | ---: | ---: | ---: |
| Read stock | −2.04 [−2.42, −1.67] | −2.08 [−2.50, −1.58] | −1.71 [−2.33, −1.17] | −1.58 [−2.00, −1.21] |
| Reserve stock | −2.04 [−3.29, −0.88] | −1.12 [−2.17, +0.04] | −2.00 [−2.71, −1.13] | −2.08 [−2.54, −1.58] |
| Read review | −1.75 [−2.44, −1.08] | −0.96 [−1.75, −0.08] | −1.92 [−2.46, −1.42] | −1.38 [−1.83, −0.96] |
| Complete review | −1.00 [−1.50, −0.46] | −0.92 [−1.29, −0.54] | −1.21 [−1.92, −0.54] | −1.38 [−2.25, −0.50] |

The p95 below uses 512 sums of 64 calls per task and installation,
including startup and retirement. Differences compare the p95s.

| Task | p95 A / B, ms | B − A, ms | p95 D / C, ms | C − D, ms |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 10.29 / 10.13 | −0.17 [−0.38, −0.06] | 10.32 / 10.09 | −0.23 [−0.48, −0.11] |
| Reserve stock | 13.24 / 12.93 | −0.31 [−0.59, −0.02] | 13.30 / 12.90 | −0.41 [−0.61, −0.20] |
| Read review | 13.98 / 13.37 | −0.60 [−1.08, −0.26] | 14.14 / 13.38 | −0.76 [−1.08, −0.31] |
| Complete review | 20.60 / 20.56 | −0.04 [−0.65, +0.31] | 20.79 / 20.54 | −0.25 [−0.74, +0.40] |

Both comparisons measured lower steady elapsed time on all four tasks.
The repeated reservation CPU interval includes zero. The 64-call p95
for completed reviews is inconclusive in both pairs. These differences
are local to the matched runs on this shared Mac.

With `evidence.signal` read during every completed review, the steady
CPU differences were +0.33 and −0.08 µs. The corresponding 64-call
elapsed p95 differences were +0.41 and +0.61 ms, then +0.86 and
+0.98 ms on a repeat. Swapping the old and new installations' positions
in the execution order yielded −0.75 and −0.70 ms. Each p95 interval
included zero. Pooling 3,072 lifetimes per SDK, with whole sets
resampled within each of the three runs, gave +0.033 ms
[−0.541, +0.561]. This workload showed no consistent change in p95.

### Cancellation and delivery checks

```sh
npm run build --prefix packages/javascript
node --test --test-reporter=spec --test-name-pattern='task verification' packages/javascript/test/task-host.test.mjs
node --test --test-reporter=spec --test-name-pattern='task verification (avoids|ignores)' packages/javascript/test/task-host.test.mjs
node --test --test-reporter=spec --test-name-pattern='alternating compilation pairs switch' benchmarks/worker-reuse/run.test.mjs
node --expose-gc --test --test-name-pattern='closed review attempts release' consumer/javascript/tests/context-bound-tasks.test.mjs
```

The first focused check counted two joins instead of one before the
verifier touched the signal. With a getter alone, the second verifier
saw three joins instead of four for both immediate and delayed reads.
All six focused tests passed with B. Both offline packages passed 68
Consumer checks and 188 shared SDK checks. B passed two additional
allocation checks that failed on A.

Across default, sequential v1 and sequential v2, both packages agreed
on six inventory cancellation cases, 24 guarded review cases and 24
review verification cases. Cancelling before the commit left no write.
Cancelling after it left exactly one. A missing read grant or a visit
change withheld the result. A new read-only host confirmed the
retained state without retrying the write. On the successful
completion path both packages created three timed Effect signals,
read two snapshots and performed one click.

The first Node Consumer run found a rotation check that expected 140
joins when the stock verifier never read the signal. It observed zero.
The [test wrapper](../../benchmarks/worker-reuse/run.test.mjs) now
explicitly requests the signal on every verification. It checks for no
early join across alternating task IDs, 140 distinct signals in each
order, cancellation on close and zero Effect timers. The timed
inventory workload itself still uses the original verifier.

The lower-level host kept the first abort reason in both orders.
We also kept each task host open after 63 reads and one completion.
For each of the three signal access patterns, 66 Effect signals, 64
evidence objects, 128 snapshots and 64 reports were unreachable through
weak references after 5.1 seconds and eight forced collection turns.
The two reader groups also released all 64 verification signals each.
The check passed again after close. This measures the sampled objects
in these runs only.

The four related files passed 132 checks. The JavaScript group passed
659 SDK and 115 frontend tests. The Node Consumer group passed 25 and
77 tooling checks, 861 Consumer tests and 11 plus 3 Tauri checks.
The portable task, operation evidence and registered GUI groups
passed. Six operation cases and 15 GUI cases agreed across Rust,
Node and C#. The run logged the SQLite experimental feature notice,
an `xcrun` warning during a local Rust build and `CSSM_ModuleLoad()`
during .NET restore. All three steps completed. Other operating systems,
browsers and installed desktop apps were outside this measurement.

## 2027-01-01 — Node snapshot isolation

The [previous trial](#2027-01-01--review-snapshot-allocation) attributed
8,836 bytes to the two snapshots of a completed review. We installed its
final SDK again as A (`51e737aaf6ed`) and compared it with B
(`40fdc2f63107`). Both used Release worker `7787c763a074` and sequential
v2 on macOS 27.0.1 arm64, Apple M2 and Node 24.6.0. These SHA-256
prefixes identify local 0.5.2 artifacts on `a39eaab` with working
changes. All five package exports kept their declarations. Both runs
used the existing [stock tasks](../../consumer/javascript/agent/stock-tasks.mjs)
and [review tasks](../../consumer/javascript/agent/review-tasks.mjs).

### Allocation per invocation

These are medians of four fresh processes per SDK, with 256 warmup
and 2,048 measured calls each. V8 sampled allocations including collected
objects every 2,048 bytes on average. Each sample belongs to one stage.
The totals have their own medians. The last row covers both snapshots.

| Complete review, estimated bytes | A | B |
| --- | ---: | ---: |
| Field names | 2,347 | 668 |
| Property descriptors | 2,297 | 2,323 |
| Owned records | 2,502 | 429 |
| Setup, traversal and freezing | 1,575 | 1,183 |
| **Both snapshots** | **8,728** | **4,580** |

Separate GC counters measured total allocation including host setup
and caller checks. All 16 paired differences were negative. These
figures describe allocation traffic. Retained heap can differ.

| Task | Effects | Snapshots A → B, bytes | Total A → B, bytes | Total change |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 1 | 3,806 → 2,431 | 50,757 → 49,038 | −3.4% |
| Reserve stock | 2 | 3,920 → 2,428 | 64,437 → 63,035 | −2.2% |
| Read review | 1 | 8,826 → 4,541 | 93,273 → 88,484 | −5.1% |
| Complete review | 3 | 8,728 → 4,580 | 130,188 → 125,939 | −3.3% |

The [Node host](../../packages/javascript/src/node/operation-host.ts)
can identify proxies. For ordinary records, [snapshot capture](../../packages/javascript/src/agent/data.ts)
checks for symbols separately and reads all own string names, including
hidden fields. Proxies and portable hosts still enumerate once. The
same 24 descriptors per review and eight per stock task were checked
in both packages. In an isolated test on plain review records, copying
fields via individual descriptors cost 2.77 µs of CPU across two
snapshots. Getting descriptors in bulk cost 8.50 µs. Checking for
getters and then reading fields directly cost 3.69 µs.

For small records the host removes the prototype of a fresh empty
object before assigning any key. Changing layouts can make this costly.
Each observing Node host keeps 16 numeric layout hints for the first
16 ordinary rows. A row with more than 16 keys, a key longer than 64
UTF-16 units or a changed hint uses the dictionary path. These limits
only select storage. Even a collision cannot supply a key, a value, a
permission or a verification result.

To isolate the record change, we compared the field-name-only build
D (`3f56a318e7d5`) with B in a separate run. The two review snapshots
fell from 7,018 to 4,625 bytes. Total allocation fell from 128,482 to
126,021 bytes. In a separate loop over a single review observation
without a worker, A allocated 4,242 and B allocated 2,153 bytes. B used
436 ns less CPU per snapshot [379, 470] across 12 independent pairs.

### When field names change

Creating compact records unconditionally raised allocation from
1,906 to 2,112 bytes when one of three keys changed on every call.
With the dictionary fallback, B used 1,737 bytes including input
creation. The following isolated results use four pairs for allocation
and 24 pairs for CPU. The last two rows exclude input creation.

| Three-field record | A bytes | B bytes | Paired CPU B − A, ns |
| --- | ---: | ---: | ---: |
| Generate and read a new key each time | 1,906 | 1,737 | +66 [45, 96] |
| Read an unseen key from prepared records | 1,380 | 1,212 | +266 [245, 278] |
| Rotate 32 prepared layouts | 1,377 | 1,105 | −53 [−69, −39] |

On the same B package, forcing a single mixed-key enumeration and a
dictionary saved 280 ns on prepared records with unseen keys but added
184 bytes. It also cost 47 ns and 288 bytes on the rotating layouts.
We kept the storage fallback and separate key lists for ordinary Node
records. Applications that continually generate new keys may trade CPU
for less allocation.

### CPU and elapsed time

We rotated four independent Node processes with one installation
active at a time. C repeated B. One run measured Node main-thread CPU.
Another measured elapsed time without thread probes. For each task we
paired calls 3 through 63 in 16 sets of 32 worker lifetimes, giving
31,232 steady pairs.
Differences are paired medians in µs. The 95% intervals use 10,000
resamples of the 16 sets. The last column gives the p95 of 512 sums
of all 64 calls in ms, including startup and retirement.

| Task | CPU B − A | CPU C − A | Elapsed B − A | Elapsed C − A | 64-call p95 A / B / C |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | −0.88 [−1.79, −0.29] | +0.12 [−0.83, +1.04] | −1.69 | +0.21 | 86.91 / 90.10 / 68.51 |
| Reserve stock | +1.12 [−0.17, +2.54] | −0.04 [−1.17, +1.25] | −3.54 | −1.96 | 82.68 / 69.55 / 81.89 |
| Read review | −4.75 [−5.92, −3.92] | −4.46 [−5.71, −3.42] | −3.17 | −3.63 | 96.44 / 98.95 / 94.17 |
| Complete review | −3.83 [−6.12, −2.33] | −4.50 [−7.21, −2.48] | −3.54 | −3.13 | 133.96 / 134.66 / 139.12 |

Both installations reduced steady CPU on the review tasks. Compared
with D, C saved another 3.54 µs [2.62, 4.79] on reads and 2.54 µs
[1.08, 4.71] on completions. The inventory CPU changes did not repeat
across B and C.

For completion, elapsed B − A was −3.54 µs [−10.17, +2.29] per
steady call. The 64-call p95 difference was +0.70 ms [−30.51,
+17.48]. Sets 9 and 10 accounted for the largest concentrations of slow
groups across the four installations on all four tasks. For completion
they held 75 of the 104 slowest groups (26 per installation). Omitting
one set at a time moved that p95 difference between −9.08 and +3.09 ms.
All reported comparisons retain every set.

Repeating the same elapsed run under lighter machine load gave the
following paired medians in µs and 64-call totals in ms.

| Task | Steady B − A | Steady C − A | 64-call p95 A / B / C | p95 B − A |
| --- | ---: | ---: | ---: | ---: |
| Read stock | +0.21 | −1.04 | 25.98 / 27.10 / 26.49 | +1.11 [−1.55, +4.60] |
| Reserve stock | −0.50 | −1.62 | 29.77 / 30.97 / 30.98 | +1.20 [−1.30, +3.22] |
| Read review | −3.08 | −3.88 | 36.73 / 37.81 / 39.52 | +1.07 [−3.20, +7.35] |
| Complete review | −2.58 | −2.71 | 45.03 / 46.07 / 46.99 | +1.05 [−9.66, +2.15] |

In two additional runs sharing a Node parent, we varied the task and
SDK order and included AA and BB controls. The steady completion
differences were −6.02 and −2.04 µs. The 64-call p95 differences were
+0.41 and −2.70 ms. The direction changed and all four repeated
independent p95 intervals include zero. We cannot attribute a tail
change to this patch.

### Regression checks

With the lean worker available, run the focused checks from the repository root.

```sh
npm run build --prefix packages/javascript
node --test --test-reporter=spec --test-name-pattern='plain observations|small observation records|a changing observation layout|observation keys reject|matching field names' packages/javascript/test/operation-host.test.mjs
node --test --test-name-pattern='independent snapshots|revoking read at the second observation' consumer/javascript/tests/context-bound-tasks.test.mjs
```

The first tests observed four mixed key lists and six dictionaries
on stable rows. Both counts fell to zero. The first compact variant
missed all three fallbacks on changing keys. B took all three. Replacing
a value with an accessor between execution and verification led to
rejection without running the getter or admitting a second attempt.

Both offline installations passed 68 Consumer checks and 149 shared
SDK checks. B also passed the three allocation checks. Results and
write counts agreed in 24 review interruptions and six cancellation
cases on stock across default, sequential v1 and sequential v2. Losing
read access at verification withheld the result. The click remained
committed once and a fresh read-only host confirmed it. All 3,058
local paired comparisons agreed on values, errors and visitation order.

The six related files passed 148 tests. `sh scripts/check.sh javascript`
passed 653 SDK and 115 frontend tests. `node-consumer` passed 25 and
77 tooling checks, 861 Consumer tests and 11 plus 3 Tauri host tests.
`portable-tasks` passed 15 and 50 tests. Rust, Node and C# agreed on all
six `operation-evidence` and 15 `registered-gui` cases. Both .NET
restores printed `CSSM_ModuleLoad()`. The builds reported zero errors
and both comparisons completed. These checks used this Mac only and
did not exercise browsers or installed desktop applications.

## 2027-01-01 — Review snapshot allocation

The previous [Node allocation study](#2027-01-01--node-allocation-per-call)
attributed 36,345 bytes per completion to observation and verification.
We kept all five control reads. Four occur during the call. The benchmark
also checks the live button **after** the invocation timer stops.

We installed the previous SDK A (`e9c3850f8eed`) and B (`51e737aaf6ed`)
offline. Both used the same Release worker (`7787c763a074`), sequential
v2, macOS 27.0.1 arm64, Apple M2 and Node 24.6.0. These are SHA-256
prefixes for local 0.5.2 builds on `a39eaab` with working changes.
Three of 81 package files changed, all JavaScript. Declarations matched.

### Where the allocations went

Each column gives median estimated bytes per completed review. Four
fresh processes per installation sampled all allocations, including
collected objects, at a 2,048-byte interval. Each process warmed up
with 256 calls and measured 2,048. One stack contributes to one row
above the subtotals. Medians are taken separately.

| Work | A | B |
| --- | ---: | ---: |
| Before and after control reads | 10,037 | 4,069 |
| Inspect and confirm reads | 10,115 | 3,973 |
| Detach and freeze both observations | 10,582 | 8,836 |
| Verification | 802 | 766 |
| **Inside the invocation** | **31,534** | **17,649** |
| Caller's independent check | 4,988 | 2,066 |
| **Including that check** | **36,497** | **19,702** |

[Public observations](../../packages/javascript/src/agent/registered-evidence.ts)
now build ordinary mutable rows directly from the descriptors captured
at each read. They still validate the exact fields, Unicode, raw byte
budget and escaped size. A first attempt copied large valid rows again
when a conservative bound was inconclusive. Counting raw bytes during
validation allows an exact encoding of the same rows in that case.

[Snapshot capture](../../packages/javascript/src/agent/data.ts)
walks the existing key list by index and only replaces nested containers.
It still checks every scalar and visits numeric keys in detached order.
A shallow freeze by the application confers no trust. No observation
crosses an invocation, permission check or visit through a cache.

A separate run used V8 allocation counters between collections with
the same repeat counts. Each row includes host setup and caller checks.
All 16 paired differences were negative. A counter wrapped in an earlier
trial. We kept that trace separate and checked the full final run for
out-of-range counts.

| Existing task | Effects | A bytes/call | B bytes/call | Change |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 1 | 51,904 | 50,679 | −2.4% |
| Reserve stock | 2 | 65,928 | 64,457 | −2.2% |
| Read review | 1 | 107,668 | 93,247 | −13.4% |
| Complete review | 3 | 147,127 | 130,157 | −11.5% |

These measurements describe allocation traffic. They do not establish
a reduction in retained heap, process memory or latency.

### Time in the Node main thread

We ran each installation in a separate Node process, one active at a
time, rotating order. C installed B again. D (`b8dfde346864`) kept
the old JSON traversal and changed only control reads. The table gives
paired median differences in microseconds per call with 95% intervals
from 10,000 resamples of 16 sets. Each task had 32 groups per set
and 31,232 steady pairs per comparison, calls 3 through 63 of 64.

| Task | B − A | C − A | D − A |
| --- | ---: | ---: | ---: |
| Read stock | −0.17 [−0.79, +0.42] | −0.25 [−0.79, +0.25] | −0.12 [−0.54, +0.33] |
| Reserve stock | −0.62 [−1.42, +0.12] | −0.50 [−1.46, +0.46] | −0.25 [−1.12, +0.62] |
| Read review | −2.48 [−3.12, −1.71] | −2.62 [−3.71, −1.50] | −2.46 [−3.46, −1.62] |
| Complete review | −3.50 [−5.38, −1.98] | −3.83 [−5.25, −2.38] | −3.29 [−4.92, −1.88] |

Control reads accounted for most of the measurable CPU change. For
completion, C minus D was −0.50 µs [−1.75, +0.54]. This run could
not resolve additional CPU savings from traversal alone. In a separate
D versus B allocation run, detaching and freezing the two observations
fell from 10,664 to 8,753 bytes. Both packages took new snapshots.
Whole-run allocation fell from 132,344 to 130,073 bytes per completion.

An isolated check repeated each function 100,000 times per process.
A public control read fell from 4,019 to 1,841 bytes and from 1.63
to 1.10 µs of thread CPU. A frozen observation alone fell from
4,292 to 4,242 bytes. This hot loop measured much less of a change
than two freezes inside a real worker task. We used separate runs
for allocation and CPU and did not extrapolate from the loop.
Reading 64 controls with 512 ASCII characters per value dropped from
304,744 to 178,069 bytes, covering the earlier large-list regression.

### Wall time and tail variation

We repeated the independent runs without thread probes. Steady columns
show paired median changes per call in µs. The last three columns give
the p95 of 512 sums of 64 invocation times in ms. The sums include
startup and retirement, excluding gaps and additional waits for close.

| Task | Steady B − A | Steady C − A | p95 A | p95 B | p95 C |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | +0.04 | +0.42 | 17.77 | 16.98 | 17.17 |
| Reserve stock | −0.46 | +0.48 | 22.85 | 24.88 | 26.14 |
| Read review | −2.79 | −2.46 | 34.96 | 32.64 | 33.70 |
| Complete review | −2.96 | −2.58 | 53.37 | 49.28 | 46.56 |

All eight 64-call p95 difference intervals crossed zero. For example,
completion B − A was −4.09 ms [−9.93, +2.85]. Reservation rose by
2.04 ms [−2.49, +4.42]. D also rose by 1.94 ms, although inventory
never reads a registered control. As a follow-up we pooled A and D
against B and C by JSON traversal. In both pools the same two sets
held 30 of the slowest 52 groups. The p95 difference was +1.20 ms
[−1.06, +2.89]. This clustering limits attribution to the SDK.

Two more runs shared a Node process across a pair of installations.
We alternated AB, BA and same-package controls, then changed the task
and installation order. Steady completion improved by 3.54 and 3.37 µs.
The 64-call p95 changed by −2.91 and −4.08 ms on completion and by
+0.61 and +0.18 ms on reservation. Each interval included zero.
Same-package steady read-review calls differed by 1.52 µs in the
second run, so we give more weight to the independent runs.

### Regression checks

The focused checks can be run after building the SDK and the lean
worker from the repository root.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='publishes the captured controls|large public observations' packages/javascript/test/registered-application.test.mjs
node --test --test-name-pattern='review snapshots walk' packages/javascript/test/agent-data.test.mjs
node --test --test-name-pattern='independent snapshots|revoking read at the second observation' consumer/javascript/tests/context-bound-tasks.test.mjs
```

Two reads of two controls previously created four discarded records.
One review snapshot used six key iterators. The large-list check saw
127 private rows across one valid and one oversized read. All three
counts fell to zero. The same three checks reproduced on installed A.
A separate write counter saw 20 scalar assignments fall to 10.

The [review Consumer](../../consumer/javascript/tests/context-bound-tasks.test.mjs)
reused one frozen envelope with mutable children. A read and a completion
gave four independent frozen snapshots. The first three stayed pending,
the last recorded one completion, and revocation prevented another read.
When read permission was withdrawn at the second observation, neither
installation delivered the outcome or called the application verifier.
The committed click remained. A new read-only binding verified it once.
Both installations passed 68 Consumer tests and agreed on 24 review
interruption cases across default, sequential v1 and sequential v2.
They also passed six stock cancellation controls and the signal
retirement check. A passed the 119 shared SDK checks. B passed all
122. All 721 local comparisons agreed on values and errors across
public rows, canonical reads and nested JSON.

The six focused files passed 143 tests. `sh scripts/check.sh javascript`
passed 648 SDK and 115 frontend tests. `node-consumer` passed 25 and
77 tool checks, 861 Consumer tests and 11 plus 3 Tauri host tests.
`portable-tasks` passed 15 checks and 50 installed tests. All six
`operation-evidence` cases matched across Rust, Node and C# on this
Mac. We did not measure other platforms, browsers or installed GUIs.

## 2027-01-01 — Node allocation per call

On Node 24.6.0 a closed review session could keep timed Effect signals
alive after their five-second budget. A [review regression](../../consumer/javascript/tests/context-bound-tasks.test.mjs)
observed 66 signals through weak references across 63 reads and one
completion. After close, 5.1 seconds and eight collection turns, all
66 were still reachable on the previous installation and none on the
new one. Both recorded one completion.

We installed [the previous SDK C](#2027-01-01--review-lifetime-tails)
as A (`27c865c06f09`) and the update as B (`e9c3850f8eed`) offline on
macOS 27.0.1 arm64, Apple M2. Both used 0.5.2 on `a39eaab` with local
changes and Release worker `7787c763a074` in sequential v2. Digests
are SHA-256 prefixes. Only four emitted JS files changed in 81 files.

### Signals after retirement

In a separate control, 128 joins of two ordinary signals left zero
signals after retirement. Adding a timeout left 385 when cleanup
created the default or an explicit `AbortError`. Preparing a distinct
error per attempt ahead of time left zero. This is consistent with a
lazy stack keeping the surrounding work reachable. The measurements
cannot identify a V8 root or predict behavior on other Node versions.

The [host](../../packages/javascript/src/node/operation-host.ts) now
creates the standard reason at entry. Its diagnostic stack starts there.
It still aborts at retirement, keeps the caller’s reason if cancellation
wins and leaves the private commit gate unchanged. No forced collection
or timer changes are part of the SDK.

We also counted all `AbortSignal` instances via `node:v8` in isolated
processes after 256 warmups and 2,048 calls. After collections at about
5.3 and 13 seconds, A retained 6,916 on review read and 11,524 on
completion. B had zero in both cases. Signals can still remain live
within the budget. The counts include internal signals.

We kept two hosts open across three batches of 256 calls per host.
After each batch we allowed 5.2 seconds and eight collection turns.
A still held all 1,536 observed read signals or all 4,608 completion
signals at the third check. B held none at any check. Each B process
kept just two host signals until close. All three batches verified.

### Per-call allocation

[Small Effects](../../packages/javascript/src/operations/index.ts)
decode into their own detached argument record. Multiple parameters
still follow declaration order. [Record checks](../../packages/javascript/src/agent/data.ts)
and [frame checks](../../packages/javascript/src/node/worker-protocol.ts)
avoid temporary containers and callbacks. Required keys, descriptors,
scalar validation and freezing are still checked.

Each cell is the median of four Node runs with 2,048 calls after 256
warmups. V8 `--trace-gc-nvp` allocation between bounding collections
includes setup, assertions and caller readback. Worker allocations are
outside the process. All 16 matched runs allocated less on B.

| Task | Effects | A bytes/call | B bytes/call | Change |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 1 | 53,569 | 51,899 | −3.12% |
| Reserve stock | 2 | 68,336 | 65,916 | −3.54% |
| Read review | 1 | 110,473 | 107,702 | −2.51% |
| Complete review | 3 | 151,100 | 147,100 | −2.65% |

Separate inspector samples included collected objects at a mean interval
of 2,048 bytes. In B, per completion, we attributed about 36.3 kB to
readback including 5.0 kB of caller checks, 23.2 to signal handling,
19.5 to dispatch and 15.3 to worker protocol processing. These estimates
depend on the sampled stacks and omit other work.

Four separate allocation runs per isolated operation showed about
216 bytes saved for a single-string dispatch and 192 bytes for the
shape checks on a report and its result. Their paired median CPU
costs fell by 14.5 and 9.5 ns across 12 runs. Strict JSON parsing
alone allocated the same amount. One detached field and a review
snapshot still took 672 and 4,292 bytes, above the local exploration
targets of 650 and 4,250. These measurements overlap.

### Inventory and review timings

Each trial used 16 sets of AB, BA and two same-package controls.
In each Node process we warmed 128 pairs and measured 1,024 pairs.
Each side completed a group of 64 before switching. We changed task
order and installation placement in trial 2. We compared 512 mixed
worker pairs per task per trial, resampling whole sets 10,000 times
for the 95% intervals. No CPU or GC probes ran in these trials.

| 64 calls, p95 in ms | Trial 1 A → B | Change [95% interval] | Trial 2 A → B | Change [95% interval] |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 13.15 → 14.99 | +1.84 [−1.08, +6.34] | 18.46 → 17.35 | −1.11 [−5.14, +1.74] |
| Reserve stock | 28.14 → 30.85 | +2.72 [−5.20, +7.18] | 22.63 → 22.74 | +0.11 [−17.00, +1.52] |
| Read review | 31.90 → 29.82 | −2.07 [−7.49, +2.97] | 29.98 → 28.97 | −1.02 [−6.66, +3.53] |
| Complete review | 29.54 → 28.79 | −0.75 [−2.81, +4.79] | 34.13 → 33.39 | −0.74 [−4.89, +5.07] |

These sums include startup, the first task and retirement on call 64.
Adding the remaining wait for close before ranking changed completion
p95 by −0.92 ms [−3.15, +5.07] and −0.01 ms [−4.74, +5.22].
All eight intervals for the 64-call p95 differences include zero.

Across 31,232 steady pairs per task (calls 3–63), completion's paired
median fell by 2.08 and 2.21 µs. Yet the same-package controls differed
by +5.08 and +6.25 µs. Sharing a Node process makes small differences
hard to interpret.

We then separated the installations into independent Node processes.
We balanced their execution order over 16 sets of 32 groups, with
one process active at a time. B and C installed the same new package.
Completion p95 was 28.48 ms on A, 30.17 on B and 28.02 on C.
The differences from A were +1.70 ms [−3.09, +4.29] and −0.46 ms
[−2.53, +3.12]. Per steady call the paired changes were −2.58
and −1.29 µs. Read review improved by 2.08 and 2.83 µs.

In another independent run with thread clocks, the per-call median
CPU difference for review completion was −1.50 µs [−2.38, −0.42]
and −1.21 µs [−2.33, −0.08] for B and C against A. For review read
it was −2.00 and −1.83 µs. Both inventory intervals included zero on
both installations. A fourth process used the intermediate field
iterator. Against that build, steady completion time was unchanged
on B and 1.08 µs higher on C. We cannot attribute the savings to
indexing alone.

### When the slower group moved

In a separate CPU trial, B's mean time for 64 review completions
rose from 17.725 ms around the median to 23.706 ms around p95.
Main-thread CPU accounted for 5.20 ms of that 5.98 ms increase,
event-loop idle time for 0.19 ms. The remainder can include scheduling,
blocking and measurement error. This split depends on load. Ranking
the 16 sets by stock reads in separate control processes, B's review
p95 in trial 1 rose from 22.07 ms in the fastest four to 67.21 ms
in the slowest four. A rose from 23.11 to 62.60 ms.

In 24 Node processes observing GC, each with 64, 128 or 192 warmups
per side, one major collection overlapped a measured group of 64
review completions. Median direct overlap was 1.96 ms. Counting
calls in each process from warmup, the affected group began at
call 897 in all six AA processes, 1,025 in all twelve mixed processes
and 1,089 in all six BB processes.

We added 12 processes to bring every pairing and warmup combination
to three observations. All 12 matched those positions. The new
overlap median was 1.65 ms. In the two earlier ordinary trials, the
highest median worker-pair time occurred at pair 6 on AA and at
pair 7 on AB, BA and BB. At the predicted position, the mean of the
two workers exceeded the average of the neighboring pairs in 31/32
AA processes and 27/32 BB processes. This retrospective check shows
a shift in timing. It cannot assign the entire peak to collection or
establish a lower p95.

### Allocation and lifetime regressions

Run from the root with the installed Consumer dependencies, the lean
worker for the in-tree tests and the Release worker for the benchmark.
The GC test only registers with `--expose-gc`.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='zero and single parameter Effects|preserves declared parameter order' packages/javascript/test/operations.test.mjs
node --test --test-name-pattern='worker shape checks|no new field iterator' packages/javascript/test/worker-protocol.test.mjs
node --expose-gc --test --test-name-pattern='closed review attempts release|custom registry observes|Effect retirement calls abort' consumer/javascript/tests/context-bound-tasks.test.mjs consumer/javascript/tests/worker-reuse.test.mjs packages/javascript/test/operation-host.test.mjs
node benchmarks/worker-reuse/abort.mjs
```

Four small Effects used eight records before the change and four
afterwards. An intermediate loop created one iterator per shape check,
now zero. The signal test went from 66 retained to zero. The historical
[abort probe](../../benchmarks/worker-reuse/README.md) first missed the
prepared reason. It now exercises both diagnostic orders and replays
the two December archives. It replaces the reason inside the probe
and cannot measure the cost paid at entry.

Both offline installations passed 66 Consumer tests. In default, v1
and v2, cancellation before a reservation left no write, cancellation
after it left one, the caller saw the original reason and a fresh
authorized read confirmed the count.

The local `javascript` group passed 645 SDK and 115 frontend tests.
`node-consumer` passed 25 and 77 tool checks, 859 Consumer tests and
11 plus 3 Tauri host checks. `portable-tasks` passed 15 checks and
50 installed tests. All six `operation-evidence` cases agreed across
Rust, Node and C#. The lost save reply left one write and zero jobs.
The timing results apply only to the tested Mac and Node version.

## 2027-01-01 — Review lifetime tails

The [23.06 ms increase](#what-the-sdk-change-alone-saved) was measured
with alternating installations. With each application completing
all 64 calls in sequence in the same Node process, the A/B gap was
+0.11 ms [−1.76, +2.25]. In the original trial both installations
slowed down in the same time windows.

We used macOS 27.0.1 arm64, Apple M2, Node 24.6.0 and 0.5.2 on
`a39eaab` with local changes. Every installation used Release worker
`7787c763a074` in sequential v2. SHA-256 prefixes identify the original
SDKs A (`d9ed65f04acf`) and B (`383676ac7dde`) and the new application
reader C (`27c865c06f09`). We timed stock `invoke` or the review
caller's selection by Effect through verified return. Every call had
a fresh ledger or review board. We checked state, clicks, completions,
reports, compilation flags and process status.

### Where the original increase occurred

The Node parent was warm. Each row shows **one child** at rank 487
of 512 by sum of invocation times. The first call includes launch,
compilation and its task. Call 64 starts retirement. Gaps and subsequent
closure are separate. The arms reached p95 in different pairs.
Times are rounded.

| Worker at p95, ms | First call | First reuse | Calls 3–63 | Call 64 | Sum |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original A | 7.322 | 2.424 | 141.367 | 1.129 | 152.242 |
| Original B | 11.103 | 3.764 | 157.052 | 3.383 | 175.301 |
| Fresh contiguous A | 2.956 | 0.253 | 21.036 | 0.660 | 24.904 |
| Fresh contiguous B | 4.037 | 0.328 | 20.100 | 0.546 | 25.011 |

Calls 3–63 accounted for 15.685 ms of the original gap. Their mean
across ranks 474–500 grew from 117.37 to 145.03 ms. For each SDK,
25 of the slowest 26 workers came from the last five of 16 sets.
Only eight pairs had both workers at or above their respective p95s.

Each set used AB, BA and two same-package controls. Each order had
128 warmup and 1,024 measured pairs, balancing who went first across
lifetimes. Interleaved runs alternated within each pair of calls.
Contiguous runs finished all 64 on one side before switching.
Intervals use 10,000 paired resamples of whole sets within each trial.

| Review completion, ms | A p95 | B p95 | B − A and 95% interval |
| --- | ---: | ---: | ---: |
| Original, interleaved | 152.24 | 175.30 | +23.06 [+1.82, +51.37] |
| Repeat, interleaved | 25.22 | 26.45 | +1.23 [−1.48, +2.96] |
| Original contiguous check, 32 sets | 26.91 | 27.30 | +0.39 [−0.72, +1.28] |
| Fresh, interleaved | 34.18 | 35.08 | +0.90 [−2.46, +1.33] |
| Fresh, contiguous | 24.90 | 25.01 | +0.11 [−1.76, +2.25] |

Using separate AA and BB processes gave −12.33 ms [−45.71, +8.66]
in the original trial and +3.66 ms [+0.69, +6.07] in the fresh
contiguous trial. Those processes ran at different times. Smaller
regressions remain possible. The
[inventory benchmark](../../benchmarks/worker-reuse/README.md#check-whether-a-p95-change-repeats)
now also preserves the phases of the worker at p95 in `lifetime_sums`.
Its own intervals resample worker pairs within four trials.

### Retirement and the next result

In the fresh contiguous A/B trial, p95 from return to the parent's
`exit` event was 1.06 / 1.13 ms and to `close` was 1.08 / 1.15 ms.
Adding each worker's own remaining wait before ranking gave
25.75 / 25.84 ms. First call to closure, including fixture preparation
and checks between calls, gave 27.63 / 27.80 ms. The OS may finish
before the parent receives these events.

On one endpoint we alternated waiting for the previous child's
`close` and continuing immediately. Both paths retired at 64. Waiting
increased the paired median from prior return to next verified result
by 250 / 248 / 267 / 278 µs on B for stock read, reservation, review
read and completion (512 pairs each). Completion's interval was
[+230, +307] µs. Its p95 changed by −60 µs [−395, +276]. We kept
the existing overlap.

### Shared load and runtime work

We ranked sets by the stock-read median in separate control processes
without using the review data. In the original trial, the fastest
four sets had a 9.37 ms stock median and completion p95s of 22.80
and 22.51 ms. In the slowest four these rose to 45.20, 198.81 and
215.86 ms. This points to common variation across tasks. The original
run had no CPU counters.

In a separate trial we waited for each child to attribute its CPU
to one group. On B, comparing 26 workers near the median with 27
near p95, mean Node main-thread CPU rose from 11.61 to 24.77 ms,
event-loop I/O wait from 2.62 to 6.79 ms and remaining time from
3.40 to 5.72 ms. Mean worker CPU rose from 6.28 to 10.73 ms and
involuntary context switches from 6 to 83. Their work overlaps. Subtracting CPU time cannot isolate scheduler delay.

With CPU counters and ordinary retirement under varying load, B to C
changed completion p95 by +7.32 ms [−11.61, +13.16] and main-thread
CPU p95 by −1.08 ms [−3.06, +0.88]. From the fastest to slowest
stock groups, mean completion time across B and C grew from 31.85 to
73.23 ms. Main-thread CPU grew by 13.59 ms, I/O wait by 1.54 ms and
the remainder by 26.24 ms. Mean involuntary switches for the Node
process rose from 430 to 533 per worker.

Six V8 traces of A/B review completion placed a major collection
in the block covering calls 897–960 across both installations in
one Node process. With 64, 128 or 192 warmups per arm, this moved
from measured pair 7 to 6 to 5. On B/C we separately timed GC events.
In 24 of 24 completion runs, a major collection overlapped calls 3–63
in the corresponding pair. Median overlap was 2.08 ms. Instrumentation
can shift the timing.

Without GC probes, pair 6 in the fresh contiguous A/B trial was slower
than the average of pairs 5 and 7 in all 64 Node processes. The median
excess per worker was 4.46 ms. This shared peak does not explain the
full difference between packages.

### A smaller control read

We kept the transport and worker lifetime unchanged. In the
[registered reader](../../packages/javascript/src/agent/registered-evidence.ts)
we reuse the field check performed while copying the row. We still
check every descriptor, validate values and enforce the byte limit
before reporting a malformed observation. Empty and single-row reads
skip the set of identifiers. Longer lists still reject duplicate names.
The report decoder still requires the exact wire fields.

Of 81 files per installed package, only `dist/agent/registered-evidence.js`
changed from B to C. We grouped public reads of pending and
completed [review boards](../../consumer/javascript/agent/review-board.mjs).
Each batch contained 256 observations. Across 4,096 paired batches,
the median change in main-thread CPU per observation was −147 ns
[−150, −144], or −8.68% [−8.85, −8.46]. All 16 sets improved.
The same-package control was −0.03% [−0.27, +0.18].

In a separate allocation sample of 2,048 review completions per
installation, the nearest JS frame was `validInventory` for an
estimated 3.67 kB per call on B and 2.02 kB on C. These estimates
include collected objects and depend on sampling and inlining.

### Repeat with the same four application tasks

Each ordinary trial again compared 512 mixed worker pairs per task
plus the same number of control pairs. Each worker completed its own
64 calls in sequence. We swapped installation locations and rotated
the task and process order for trial 2.

| 64-call p95, ms | Trial 1 B → C | Change [95% interval] | Trial 2 B → C | Change [95% interval] |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 25.356 → 27.652 | +2.30 [−3.37, +5.67] | 26.648 → 29.427 | +2.78 [−2.81, +5.10] |
| Reserve stock | 31.638 → 30.956 | −0.68 [−6.50, +4.54] | 32.569 → 30.882 | −1.69 [−5.34, +2.76] |
| Read review | 36.252 → 38.319 | +2.07 [−6.75, +8.63] | 41.311 → 40.035 | −1.28 [−6.18, +5.06] |
| Complete review | 55.787 → 46.680 | −9.11 [−23.70, +3.08] | 49.645 → 49.854 | +0.21 [−5.84, +8.04] |

The paired median change for complete review was −0.297 ms
[−0.518, −0.178] in trial 1 and −0.144 ms [−0.343, +0.110]
in trial 2. Per steady call it was −1.79 and −1.56 µs. Same-package
controls gave −1.71 and −2.17 µs per steady call. Both stock read p95s
rose even though the inventory tasks never use the control reader.
All eight intervals for the 64-call p95 change include zero.

Using only B in one process and only C in another gave +7.70 and
+10.39 ms for completion p95. Those intervals were wide and included
zero. In trial 2, comparing identical packages within a process gave
+2.33 ms for stock read. We retain the local CPU saving and leave the
end-to-end effect open.

### Four independent Node processes

To separate heap sharing from changes in load, we kept four parents
alive, one each for A, B, C and a second installation of B (D).
Only one ran a group of 64 calls at a time. Each had 256 warmups
and 32 measured groups per set. Across 16 sets each parent took
each position equally often. The second trial reversed installation
placements, changed the order and removed CPU probes. We excluded
coordination between groups. Load also changed between trials.

| 64 calls, p95 in ms | A | B | C | D (same SDK as B) |
| --- | ---: | ---: | ---: | ---: |
| Complete review, CPU probes on | 30.574 | 32.391 | 31.405 | 32.475 |
| Complete review, probes off | 52.853 | 52.399 | 53.991 | 51.221 |
| Reserve stock, CPU probes on | 14.425 | 15.239 | 14.901 | 15.743 |
| Reserve stock, probes off | 33.207 | 34.662 | 34.349 | 34.272 |

With probes off the original B − A completion difference was
−0.45 ms [−6.46, +5.68]. For C − B the paired median was −0.103 ms
[−0.303, −0.026] but p95 was +1.59 ms [−3.60, +6.71]. Both copies
of B had higher reservation p95s than A with probes on (+0.81 and
+1.32 ms, both intervals above zero). They stayed higher without
probes (+1.46 and +1.06 ms), with both intervals spanning zero.
The earlier contiguous A/B stock comparison gave −0.29 ms
[−1.70, +0.85]. This remains a watch item. Intervals here are per
comparison, without adjustment for multiple comparisons.

### Regression checks for whole runs and application reads

With the SDK built, run these focused checks from the repository root.

```sh
node --test --test-reporter=spec --test-name-pattern="whole lifetime p95" benchmarks/worker-reuse/tail.test.mjs
node --test --test-reporter=spec --test-name-pattern="a captured row reuses" packages/javascript/test/registered-application.test.mjs
node --test --test-reporter=spec --test-name-pattern="single-control snapshots" packages/javascript/test/registered-evidence.test.mjs
```

* The first initially failed with `missing distribution of 64-call sums`.
  It now reconstructs each total and all four phases from the samples,
  including reversed trials. All ten tail analysis tests passed.
* Public and canonical reads initially rescanned two detached rows. One
  single-control snapshot also inserted an identifier into a set. Both
  focused counts reached zero. Extra fields, invalid descriptors,
  duplicate names and escaped size errors still reject the observation.

In fresh offline installations of B and C, all 66 Consumer checks
passed per package with the same Release worker. This includes grants,
cancellation, late results, visit changes and retirement. All 67 common
application checks passed on both. Two new tests for redundant work ran on C
and brought its count to 69. We did not change
grant checks, cancellation, the idle timeout, compilation reuse or
the 64-call limit.

The `javascript` group passed 641 SDK and 115 Tauri frontend tests.
The `node-consumer` group passed its 25 and 77 support tests and
859 Consumer tests. Its two Tauri runs passed 11 and 3 tests. The
second ran the three ignored by the first. The `portable-tasks` group
passed 15 tool checks and 50 installed cases. Both mappers detected
the changed reservation argument. The `operation-evidence` group
matched all six outcomes and write counts across Rust, Node and C#.
These are local macOS checks. We did not run Linux, Windows, external
accounts or a packaged desktop application.

## 2027-01-01 — Worker entry and sequential calls

The [inventory entry](../../consumer/javascript/agent/stock-tasks.mjs)
now forwards an explicit `workerReuse` choice to the existing SDK. With
the previous helper, both sequential options still started two dedicated
processes for a reservation and a read. A host can now
[opt into sequential execution](../application-operations.md#reuse-a-worker-for-sequential-tasks)
and pay for one launch in that sequence. Omitting the option still
starts two processes.

Local checkout `a39eaab` with changes, 0.5.2, macOS 27.0.1 arm64, Apple M2,
Node 24.6.0 and Rust 1.98.0. SHA-256 prefixes identify local files. We
kept Release worker `7787c763a074` from the
[previous measurement](#2026-12-30--worker-launch-to-the-first-effect).
The parent Node process and installed files were warm unless specified.

### Before Rust entry

A separate timing build (`07d324ecf1ff`) marked an executable initializer,
the call to the Rust-generated entry shim, the first statement in the
Rust binary and entry to the worker library. The worker reported these
marks on exit. The parent and child used the same uptime clock. At exit
we checked its agreement with the Mach clock used for process creation.
The 0.5.2 SDK (`d9ed65f04acf`) had local phase probes only in the
diagnostic installations.

We ranked launches by elapsed time from calling `spawn` through first
dispatch. Each row averages the same middle 5% of calls across the four
tasks (154 of 3,072 and 78 of 1,536). Each process ran 64 calls with
ordinary retirement. The columns below partition the measured interval.

| Run, µs | Call to process creation | Creation to initializer | Initializer to entry shim | Shim to Rust body | Body to worker | Worker to first dispatch | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Dec 30 | 246.9 | 2,320.9 | 46.9 | 22.3 | 1.4 | 192.4 | 2,830.8 |
| Jan 1 | 228.8 | 2,242.8 | 41.9 | 21.3 | 1.2 | 197.0 | 2,733.0 |

From process creation to the initializer the initial thread had used
1,935 and 1,852 µs of CPU. The remaining 386 and 390 µs include time
outside that thread. We cannot apportion them between loading, other
system work and scheduling. The initializer is the earliest marker in
this executable. Earlier work has no finer timestamps here.

On the parent timeline, `spawn` took 547 and 536 µs. Of those, 301 and
308 µs overlapped the child's startup after creation. In 22 launches on
Jan 1 the child even reached its initializer before `spawn` returned.
We kept negative differences. Within the earlier interval from `spawn`
return to worker entry, the wait through the initializer accounted for
2,020 of 2,091 µs and 1,935 of 2,000 µs (about 97%).

The first of two stock-read launches took an extra 240 and 353 µs
through first dispatch (paired medians across 384 and 192 pairs).
Creation through initialization took 187 and 289 µs longer, including
120 and 211 µs more initial-thread CPU. That interval was longer in
all 12 original sets and all six follow-up sets. Waiting for previous
children to close before timing left paired gaps of 167 and 239 µs. These
phase medians are independent. The timing build's overall dispatch p95
varied from 5.59 to 8.51 ms. At the latter tail, parent `spawn` and the
interval after worker entry both grew substantially.

A separate check used 64 fresh copies of the timing executable. Median
time through first dispatch was 109.32 ms on first launch and 2.82 ms
when restarting the same file. The median interval from `spawn` return
to the initializer was 106.95 and 2.00 ms respectively. The file copy,
digest and previous exit were outside the timer. This measures first
use of copied files on one Mac. It gives no bound for a cold machine.

In 768 further matched launches with the same parent probes on both
arms, median spawn-to-dispatch time was 2.267 ms for Release and
2.320 ms for the timing build. The paired median increase was 58 µs
[20, 99]. The p95 difference was −19 µs [−62, +37]. We use that build
to locate the cost. All application comparisons below use Release.

### Same endpoint, fresh authority

The dedicated path awaits clean process exit. Each explicitly selected
sequential mode accepts a scoped report. V1 compiles on every invocation.
V2 remembers just the last program. Both modes use the same 64-report
rotation and one-second idle limit as before. Logging and profiling
still retire idle workers and use a dedicated process.

We timed 48 sets with the installed SDK (`383676ac7dde`) and unmodified
Release worker. Each task saw all six orders of the three modes eight
times. We rotated task order and changed which operation came first in
alternating sequences. Six additional sets inspected raw frames outside
the timing study. We checked per-call scopes, request IDs, operation
order, Fuel, outcomes and compilation flags. Each mode started with a
new host. We checked every exit before moving to the next host.

For the two-call cases we used the inventory helper and the
[review page](../../consumer/javascript/agent/review-tasks.mjs) on one
record each. After the write we reduced grants to read-only and read
back the same record. A subsequent write was refused. Each ledger had
one reservation and each review had one completion and one click.
Leaving and returning to the review also invalidated the old binding.

| Sum of two invocations, median / p95, ms | Dedicated | Sequential v1 | Sequential v2 | Paired v2 change vs dedicated, 95% interval |
| --- | ---: | ---: | ---: | ---: |
| Reserve then read stock | 4.81 / 5.20 | 2.31 / 2.64 | 2.33 / 2.74 | −51.5% [−53.0, −50.0] |
| Complete then read review | 4.96 / 5.43 | 2.51 / 2.90 | 2.50 / 3.03 | −49.7% [−50.6, −49.0] |

Each pair required two launches in dedicated mode and one in each
sequential mode. Both v2 programs compiled. The medians of paired
percentage changes use 10,000 whole-set resamples for their intervals.
All 48 pairs per application favored v2 over dedicated execution.
Including independent checks, refusal of a new write and the wait for
all children to close reduced the savings to 44.5% and 43.0%.
Both comparisons exclude constructing the endpoint.

For repeated calls we used the same generated tasks as the earlier
release comparison, with an independent inventory or review fixture
for each invocation. Writes had real effects on those fixtures. The
inventory timer brackets `invoke`. The review timer and the two-call
cases above also include the offline caller's choice by Effect. We
averaged the first 64 invocation durations **including** launch and
retirement, then took the median across sets. The last column measures
only the next call, which requires a new child.

| µs per invocation | Dedicated | Sequential v1 | Sequential v2 | v2 call 65 |
| --- | ---: | ---: | ---: | ---: |
| Read stock | 2,306 | 139 | 140 | 2,222 |
| Reserve stock | 2,377 | 187 | 182 | 2,322 |
| Read review | 2,350 | 177 | 179 | 2,457 |
| Complete review | 2,490 | 271 | 260 | 2,616 |
| Alternate stock tasks | 2,348 | 164 | 163 | 2,312 |
| Alternate review tasks | 2,432 | 224 | 220 | 2,443 |

The first v2 stock read took 2,133 µs. The mean per call fell to 1,131,
625, 380, 252, 178 and 140 µs for prefixes of 2, 4, 8, 16, 32 and 64
calls. Including call 65 brought the average back to 173 µs. For the four
repeated tasks, the excess of call 1 over the median of calls 3–63
contributed about 32–33 µs per call over 64. This estimate includes
program and first-use work.

In the separate frame checks each repeated program compiled at 1 and
65 and was reused at 2–64. Every alternating call compiled. Relative to
v1, v2 saved a paired median 5.6% on repeated reservations and 4.6% on
repeated review completions. Intervals for reads, switches and the
two-call workflows included zero. The large difference from dedicated
workers is available with process reuse alone. No application has to
reorder its work, extend an idle deadline or cache a grant.

### What the SDK change alone saved

For sequential calls, the transport keeps the fixed worker arguments on
the endpoint. Each invocation starts with a shared zero-length buffer.
The first fragment gets task-owned storage. The two installed packages
differed in `dist/node/transport.js` only (81 files checked per package).
Both used the same Release worker, programs, host code and v2 lifecycle.

Per task and trial, 16 sets of AB, BA, AA and BB each had 128 warmup
pairs and 1,024 timed pairs per arm order. We balanced the first caller
at every lifetime position, swapped installation locations in half the
sets, and repeated elapsed timing with opposite placements and a
different task order. We measured Node main-thread CPU separately.
Each task had 31,232 mixed
pairs in calls 3–63, 512 mixed pairs of whole lifetimes and as many
same-package controls. Intervals here resample whole sets 10,000 times.

| Candidate minus previous, steady paired median, µs | Elapsed | Elapsed repeat | Node CPU |
| --- | ---: | ---: | ---: |
| Read stock | −0.58 | −0.29 | −0.33 |
| Reserve stock | −0.54 | −0.29 | −0.42 |
| Read review | −0.62 | −0.25 | −0.54 |
| Complete review | −0.75 | −0.46 | −0.67 |

All twelve intervals for those steady paired medians excluded zero.
The single-call steady p95 differences were inconclusive in both elapsed
trials. The 64-call sums include the first launch and retirement work
inside the last invocation. They exclude harness work and waiting for
the last child to close.

For review completion, p95 of those sums rose from 152.24 to 175.30 ms
in the first run, a difference of +23.06 ms [1.82, 51.37]. The paired
mean increased by 3.75 ms [0.20, 8.30]. The repeat gave
25.22 and 26.45 ms at p95, a difference of +1.23 ms [−1.48, 2.96].
Both builds ran much faster in the second trial. The first increase
merits recording even though its magnitude did not repeat.

As a check, we ran one application's 64 calls before moving to the
other installation. This gave 1,024 matched review lifetimes over 32 sets.
The sum p95 was 26.91 vs 27.30 ms, a difference of +0.39 ms [−0.72,
+1.28]. The paired median difference per steady call was −0.13 µs
[−0.50, +0.27]. A small slowdown in this workload remains possible.
We retained the reduction in allocations and make no broad latency claim.

### Checks and scope

Run the focused checks from the repository root with the SDK, lean
worker and Release worker built.

```sh
node --test --test-reporter=spec --test-name-pattern="stock entry preserves" consumer/javascript/tests/worker-reuse.test.mjs
node --test --test-reporter=spec --test-name-pattern="no empty frame buffer" packages/javascript/test/worker-reuse.test.mjs
node --test --test-reporter=spec --test-name-pattern="a reused review worker" consumer/javascript/tests/context-bound-tasks.test.mjs
node scripts/qualification/installed-tasks.mjs
```

* The stock test initially saw two `--serve` launches for both explicit
  modes. The default case passed. After forwarding the option all three
  passed with the original ledger and grant assertions.
* Two resumed calls initially made two empty `Buffer.alloc` requests.
  The same check passed at zero. Six focused transport cases passed
  before and after preparing fixed launch arguments on the endpoint.
* The review host committed a click and withheld its reply to a real
  reused v2 worker. Leaving and returning to the same record prevented delivery.
  The old binding could no longer read it. A newly authorized read-only
  host saw one completion, could not click and did not replay the write.
* The minimal inventory installation initially failed on an import of
  `review-board.mjs` from the shared worker test. Moving that regression
  to the review suite kept the inventory-only install self-contained.
  The same command passed 50 tests and both signature drift checks.
  Separately, each installed SDK passed all 66 stock, review and reuse
  Consumer checks against the same Release worker.

The `javascript`, `node-consumer`, `operation-evidence`, `tauri-portable`
and `portable-tasks` groups passed on this Mac. The SDK and frontend
suites passed 639 and 115 tests respectively. The Node Consumer passed
859 tests. Six operation outcomes and retained effects matched across
Rust, Node and C#. The repacked SDK and the Release worker used by
`portable-tasks` matched the timed files byte for byte. These checks used local
applications. Linux, Windows, the desktop GUI and external services
were outside this run.

## 2026-12-30 — Worker launch to the first Effect

The Node parent was warm. Each first call started a **new** sequential v2
worker. We used the [inventory](../../benchmarks/worker-reuse/measure.mjs)
and [review](../../consumer/javascript/agent/review-tasks.mjs) hosts on
macOS arm64, Apple M2, Node 24.6.0 and Rust 1.98.0. The installed 0.5.2
package (`d9ed65f04acf`) stayed fixed. All identifiers below are local
SHA-256 prefixes from a working tree on `a39eaab`.

### Where the time went

With the original Release worker (`d3bf26082fce`), 24 sets gave 384 pairs
per task and policy. These rows describe the first of two consecutive
launches. We averaged the same 20 calls around the median **total** time
in each row. The last column is included in the start-to-dispatch phase.

| Task, µs | Node spawn | Wait for and check ready | Submit start to first dispatch | Total | Node frame processing |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | 442 | 1,753 | 96 | 2,291 | 9 |
| Reserve stock | 476 | 1,780 | 119 | 2,374 | 10 |
| Read review | 495 | 1,847 | 102 | 2,445 | 10 |
| Complete review | 513 | 1,884 | 127 | 2,524 | 9 |

For the first stock read, the three phases account for 19.3%, 76.5%
and 4.2% of the total. The second launch in each pair took 360, 1,609
and 100 µs in the same median window, respectively.

The boundaries were entry and return of `spawn`, successful validation
of `operations_ready`, and entry to `onRequest`. The last phase includes
encoding the start, Rust compilation and the round trip. The application
callback has yet to run. On the first stock read, ready processing inside
the Node callback took 6.6 µs. Most of the 1,753 µs elapsed before it ran.

### Why launch order matters

Even with **identical** binaries and packages, stock read p95 from spawn
to first dispatch was 3,149 µs first and 2,590 µs second. For each
position, we took the 20 calls around its total p95 and averaged the
phases on those same calls. The first group spent 238 µs more in
`spawn` and 321 µs more waiting for and checking ready. From start
submission through dispatch it spent 16 µs less. Those window means
explain the location of the delay without adding phase percentiles.

Across whole first calls, Node main-thread CPU p95 was 987 vs 705 µs.
Two timing differences were visible in the
[balanced order](../../benchmarks/worker-reuse/order.mjs).

* On rotation, 716 of 768 previous child close events ran while the first
  caller awaited ready. The other 52 preceded both calls. Waiting for both
  closes outside the timer reduced the paired median CPU gap in this wait
  from 93 to 2 µs. The whole-call CPU p95 gap fell from 281 to 135 µs.
  This moved work out of the interval at a median cost of 288 µs per pair.
* With closes drained, 576 further pairs per condition gave a median
  first-minus-second elapsed difference of 222 µs. One `setImmediate`
  before the second launch gave 223 µs. Spacing the launches by an
  additional timer (about 16 ms) reduced it to 42 µs. A separate run
  without internal probes also changed the median with spacing. Its
  p95 intervals included zero. These observations cannot separate OS
  scheduling, cache residency and CPU frequency.

In the first mixed Release run below, the stock read first-call CPU
p95 difference (B minus A) was −291 µs with A first and +281 µs with
B first. Even two copies of A showed a 378 µs first-position penalty.
We kept the normal overlap and added no production delays. A two-worker
comparison can charge two retirements to one caller. The size of that
penalty does not transfer directly to a single application.

### A new copy and an ordinary restart

We copied Release worker B into a fresh file, checked its digest, ran a
full 64-call lifetime and awaited close. We then launched the same file
again with a new host. The warm Node parent used one endpoint at a time.
All 64 files had the same digest (16 per task). Copying, hashing, host
construction, and the previous exit wait were outside the timer.

| Spawn to first dispatch, all tasks | Median | p95 | Maximum | Over 1 s |
| --- | ---: | ---: | ---: | ---: |
| First use of a copied file | 123.62 ms | 787.72 ms | 3,067.80 ms | 2/64 |
| Next process from that file | 2.55 ms | 3.79 ms | 4.72 ms | 0/64 |

Node's median synchronous spawn call took 0.56 vs 0.51 ms. Waiting for
and validating ready took 122.44 vs 1.90 ms. In a separate diagnostic
build, the median time between return of
`spawn` and entry to `worker_main` was 106.85 vs 1.79 ms. The first
ready write followed entry by 0.19 vs 0.03 ms. We did not identify
which system activity accounts for the earlier delay.
We used local copies under the verification directory. We did not measure
a product installation, a reboot or a cold filesystem cache.

The first paired run had stopped on an unexpected extra launch during
warmup. It did not record the cause, so it supplied no timing samples.
A delay over one second can legitimately expire the first worker while
the other binary starts. [The regression](../../benchmarks/worker-reuse/run.test.mjs)
advances the idle clock during the other file's first launch. For distinct
binaries the [driver](../../benchmarks/worker-reuse/measure.mjs)
now closes the first read pair separately within the 128-pair warmup.
The measured series still rejects every unplanned spawn.

### Scope of the change

[The worker](../../hosts/registered/src/worker/json_lines.rs) now asks
macOS for each 32-byte challenge via `getentropy`. The previous path held
a random-device file open after the first read. Each draw uses the system call
directly and leaves the descriptor slot available. Both sequential versions
preserve the exact compact ready envelope, lowercase hex, fresh challenge
per request and failure before dispatch on OS error. Linux and Windows
retain their existing code.

Two auxiliary builds recorded timestamps on the same monotonic clock
as Node. Each wrote its timings only at retirement. In 3,072 interleaved
pairs, median first-challenge time fell from 22.25 to 2.13 µs. From
Rust entry through the ready write, p50 fell from 51.29 to 28.17 µs
and p95 from 70.33 to 38.29 µs. All twelve sets had lower paired
medians. These timings exclude the roughly 1.71 ms between the return
of `spawn` and Rust entry in that diagnostic run.

In those same diagnostics, each build had 192 stock reads per position
with normal retirement. Median time from `spawn` return to Rust entry
was 1.739 vs 1.610 ms with A, and 1.741 vs 1.618 ms with B, first vs
second. Median compilation cost stayed between 37 and 38 µs in all
four groups. The ordering difference was already visible before the
worker started compiling the program.

We also tried serializing the ready envelope directly.
Across 1,024 interleaved pairs, median encoding time fell by 2.00 µs,
but entry through the ready write cost 1.15 µs more. All eight sets
agreed on the latter direction. Comparisons without Rust markers varied
with launch order and spacing. We dropped this trial and reproduced
the retained binary byte for byte.


### Release comparison

A (`d3bf26082fce`) and B (`7787c763a074`) each used a separately
installed copy of the same package. Per task, each run contained 16 sets
of AB, BA, AA and BB, each with 128 warmup pairs and 1,024 measured pairs.
Runs 2 and 3 rotated the task order and swapped the SDK installation
directories in half the sets, with opposite schedules. CPU and elapsed
time had separate trials. Run 3 measured elapsed time only.
We checked the terminal, Fuel, operation count, ledger or
review board, and compilation status on every call. Every worker served
64 calls and exited cleanly in retained runs.

The table shows B minus A in µs. Each run has 512 mixed launch pairs
per task, 31,232 steady pairs (calls 3–63) and as many same-build
controls. The intervals come from 10,000 resamples of whole sets.
The startup column covers the entire first invocation. The phase probes stayed off.

| Elapsed time, µs, runs 1 / 2 / 3 | First-call p95 Δ | Steady paired median Δ | Paired median Δ over 64 calls |
| --- | ---: | ---: | ---: |
| Read stock | +61.54 / +4838.63 / +241.50 | −1.21 / −0.92 / −1.08 | −95.21 / −91.21 / −85.62 |
| Reserve stock | −139.29 / +1396.46 / +22.04 | −1.00 / −1.13 / −1.25 | −141.63 / −111.33 / −175.44 |
| Read review | +173.67 / +934.17 / −468.63 | −1.21 / −0.96 / −1.17 | −243.15 / −189.17 / −60.85 |
| Complete review | −98.29 / +276.96 / −219.63 | −1.63 / −1.63 / −2.25 | −100.80 / −12.80 / −374.64 |

All twelve steady paired median intervals excluded zero. Each stock
read first-call p95 estimate went up. Their 95% intervals were
[−72, +135], [−1,965, +5,656] and [−211, +923] µs. The second run
slowed across both arms. Grouping same-build controls into successive
four-set blocks, one arm's stock-read first-call p95 went from 2.73 to
19.60 ms. The 64-call sums include launch and retirement inside each
invocation. They exclude the other arm, harness and final process wait.

In a separate check we ran all 64 calls for one application before
switching workers. In 1,024 stock read lifetime pairs across 32 sets,
first-call p95 was 3.668 vs 3.739 ms, a difference of +71 µs
[−200, +350]. The paired median difference for the sum of 64 calls
was −149 µs [−205, −106]. This removes the overlap of two active hosts
and still leaves uncertainty about the first-call tail.

With Node phase markers on both Release binaries, 192 further stock
read pairs gave a median paired change of −63 µs [−223, +19] from
spawn to first dispatch. The p95 difference was −263 µs [−683, +641].
Neither interval established an improvement over that entire path.

One Node CPU run showed a +280.63 µs first-call p95 change for completing
reviews. Swapping the SDK installation directories and trial order in
16 separate review sets gave −195.54 µs. A diagnostic observer recorded
garbage collection overlapping 21 of 27 first calls above 1.5 ms of
Node CPU, including same-build cases. The observer changes scheduling.
It cannot attribute individual outliers in the uninstrumented runs.
No outlier was trimmed.

The [stock CLI](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds)
also verified and replayed four trials per mode. For reads and reservations,
steady paired elapsed changes were −1.29% and −1.03% in v1, then −1.26%
and −1.29% in v2. The p95 difference intervals included zero for both
startup and steady calls. With the same offline-installed package, both
Release binaries passed all 62 cases covering [stock tasks](../../consumer/javascript/tests/stock-tasks.test.mjs),
[reuse](../../consumer/javascript/tests/worker-reuse.test.mjs)
and [review visits](../../consumer/javascript/tests/context-bound-tasks.test.mjs).
They cover cancellation, revoked grants, lost receipts and independent
readback of retained changes. These measurements do not cover Linux,
Windows, a cold Node parent or an installed downstream application.

## 2026-12-30 — Review observations and signal retirement

We compared the [previous Node CPU candidate](#2026-12-30--node-cpu-per-inventory-and-review-task)
A (`8a2bbd38d060`) with B (`d9ed65f04acf`) on the same Release worker
(`d3bf26082fce`). These SHA-256 prefixes identify local 0.5.2 builds
from a working tree on `a39eaab`, macOS arm64, Apple M2, Node 24.6.0
and Rust 1.98.0.

### What repeats in a review

The [review app](../../consumer/javascript/agent/review-tasks.mjs)
checks the button and model before and after the task. The
[generated handlers](../../consumer/javascript/agent/review.mts)
also read the button during inspection and confirmation. All four
reads remain independent. The [application](../../packages/javascript/src/agent/registered-application.ts)
walks its slots directly while structural changes are blocked. It captures
each reader's descriptors immediately and keeps the binding name separate.
[Evidence capture](../../packages/javascript/src/agent/registered-evidence.ts)
skips descriptor checks only on the fresh, dense outer list that the
SDK builds. It still checks every row and every array supplied by the
application. Like the [JSON copier](../../packages/javascript/src/agent/data.ts),
it checks cycles along the current bounded path. Siblings that share a
child receive independent copies. An additional trial to skip scalar
assignments cost 0.67 µs per completed review under probes. We reverted
it and reproduced B's digest.

We kept the [stage boundaries](#cpu-inside-one-invocation) and took
the median of within-pair differences across eight AB and BA sets,
15,616 steady pairs per task. The two outer observations count toward
fixed work. Handler reads count toward Effects. CPU times in µs
include probes. Overlapping columns cannot be added.

| Task | Observations p50 | Paired observation Δ | Paired fixed Δ | Paired Effects Δ | Cleanup p50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | 3.58 → 3.33 | −0.25 | −0.29 | 0.00 | 5.21 → 5.25 |
| Reserve | 3.83 → 3.50 | −0.29 | −0.25 | −0.04 | 5.13 → 5.08 |
| Read review | 16.67 → 13.79 | −2.79 | −2.88 | −1.42 | 14.63 → 14.63 |
| Complete review | 17.29 → 14.29 | −3.00 | −3.08 | −2.79 | 15.92 → 15.83 |

A separate run added finer probes to the same workloads. In completed
reviews, the control work within the outer observations saved 2.75 µs
per pair and the two handler reads saved 2.92 µs. The synchronous
`abort` call alone took 12.00 µs at the median in both packages, out
of 16.04 and 16.08 µs for cleanup through report delivery. A custom
dispatcher can retain its timed signal. The SDK still retires the
signal before verification, even if the dispatcher wraps a generated
catalog.

### Installed comparisons

We repeated the [installed comparisons](#independent-installed-comparisons)
using sequential v2. Each batch used 16 sets, 31,232 mixed pairs and
31,232 same-build pairs per workload at calls 3–63. Two batches
measured CPU only at call boundaries. Two more measured elapsed time
without CPU probes. Run 2 rotated both workload and comparison order.
Δ is B minus A in µs. Brackets show 95% intervals from 10,000 whole-set
bootstrap draws.

| Task | CPU p50 A → B, run 1 | Paired Δ, run 1 | Paired Δ, run 2 | Savings (%), runs 1 / 2 | Sets favoring B |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | 70.96 → 70.79 | −0.21 [−0.29, −0.13] | −0.21 [−0.29, −0.15] | 0.32 / 0.33 | 14/16, 14/16 |
| Reserve | 95.75 → 95.63 | −0.21 [−0.25, −0.13] | −0.25 [−0.33, −0.21] | 0.21 / 0.31 | 15/16, 16/16 |
| Read review | 110.50 → 106.25 | −4.13 [−4.25, −4.00] | −4.33 [−4.50, −4.17] | 3.95 / 4.17 | 16/16, 16/16 |
| Complete review | 166.92 → 161.29 | −5.50 [−5.67, −5.25] | −5.79 [−5.96, −5.63] | 3.43 / 3.69 | 16/16, 16/16 |

| Task | Paired elapsed Δ, run 1 | Paired elapsed Δ, run 2 | p95 Δ, run 1 | p95 Δ, run 2 | Same-build p95 Δ, runs 1 / 2 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | −0.21 [−0.29, −0.13] | −0.21 [−0.29, −0.13] | −0.75 [−3.54, +2.75] | +0.33 [−2.58, +3.33] | −3.67 / +0.04 |
| Reserve | −0.21 [−0.29, −0.08] | −0.25 [−0.38, −0.17] | +5.17 [+1.04, +9.67] | +0.58 [−3.04, +2.21] | −1.92 / −0.42 |
| Read review | −4.04 [−4.21, −3.88] | −4.33 [−4.52, −4.17] | −2.96 [−9.17, +1.04] | −5.54 [−8.79, −2.58] | +0.54 / +2.37 |
| Complete review | −5.50 [−5.75, −5.33] | −5.54 [−5.71, −5.38] | −7.67 [−11.96, −3.42] | −7.75 [−11.13, −4.58] | +2.54 / −7.50 |

For completed reviews the elapsed p95 decreased in both runs.
The second run also showed a −7.50 µs p95 difference in its same-build
control. With launches, first reuses and retirements included, both
completion intervals cross zero. The clearest result is the reduction
in typical review time.

For reservations the first p95 increase shrank from +5.17 to +0.58 µs
when we repeated the comparison. With A called first the changes were
+12.13 and +7.79 µs, with B called first they were −1.33 and −7.04 µs.
These describe order sensitivity. The elapsed-only batches cannot
attribute an individual delay to the scheduler.

Reservation CPU p95 moved by −0.79 [−2.63, +1.62] µs, then by
+4.96 [+0.13, +9.50] µs. We also compared two intermediate
archives, `e18c89886ac6` and `f4159fdf50a9`. Only the module
that copies JSON observations differed
(`dist/agent/data.js`). With the same inventory tasks, the typical CPU
savings were 0.25 µs for reads and 0.21 µs for reservations. Steady
reservation CPU p95 moved by −0.17 [−2.79, +1.71] µs. Both tasks
saved 0.21 µs of paired elapsed time. Their elapsed p95 changes were
+0.58 [−0.92, +2.08] and −0.58 [−2.54, +1.13] µs respectively.

We separated the first call on each new worker from steady calls.
The Node process was already warm. For stock reads, first-call CPU
p95 rose by 108.29 µs in run 1 and 26.71 µs in run 2. Pooling the
1,024 mixed pairs after seeing this difference gave +70.92
[+5.17, +108.58] µs. The corresponding elapsed-only estimate was
−25.54 [−126.54, +118.08] µs. With only the JSON module changed,
the CPU p95 difference was +7.33 [−62.63, +41.96] µs. The first-call
CPU increase in the full comparison remains unexplained. In 256 extra
pairs with finer probes, the interval from the initial snapshot to the
first Effect accounted for most of the order sensitivity. Its CPU p95
difference was −276.38 µs with A first and +196.58 µs with B first.
That interval includes admission, launch, handshake and frame processing.

### Cost across 64 requests

To check whether the first stock read offset later savings, we took
64 fresh sets for CPU and 64 for elapsed time. Each supplied 2,048
mixed pairs of worker lifetimes and as many same-build controls. For
each worker, we summed the time inside calls 1–64, including startup and
the final call's cleanup. The arms alternated. This sum excludes time
spent in the other arm, the test harness and the final process wait.

| Read stock, µs | First-call p95 Δ | Paired median Δ over 64 calls | p95 Δ over 64 calls |
| --- | ---: | ---: | ---: |
| Node CPU | +17.67 [−1.29, +46.96] | −7.69 [−16.91, +3.13] | −18.45 [−89.80, +62.46] |
| Elapsed | +3.13 [−119.38, +433.67] | −2.00 [−19.74, +15.77] | +185.03 [−948.84, +716.62] |

The larger sample did not reproduce the earlier first-call CPU
increase with a clear sign. The elapsed mean was sensitive to extremes.
It moved by −165.16 µs across the full sample and −34.73 µs when
we trimmed 20 pairs from each end of the paired differences as a
sensitivity check. All headline estimates include the full sample.

We also grouped the original 32 sets per measure by worker. Over
1,024 paired lifetimes per workload, elapsed time for reading and
completing reviews fell by 356.82 and 371.27 µs at the paired median.
Both 95% intervals excluded zero. Neither inventory workload showed
a clear reduction over 64 calls.

### Checks on independent observations

Both packages passed the same 62 [inventory](../../consumer/javascript/tests/worker-reuse.test.mjs)
and [review](../../consumer/javascript/tests/context-bound-tasks.test.mjs)
Consumer cases, including revocation and cancellation before and after
a write, a lost receipt followed by a fresh read, and an old visit
returning to the same item. Custom handlers still observed retirement
before verification. The same VM report bytes, Fuel and application
effects were checked across builds. A reservation left one ledger
entry. Completing a review left one click and one completed record.

A separate local comparison ran 1,540 control cases on each installation,
including all 720 permutations of six fields in each application mode,
an empty table, 64 controls, changing mounts, invalid descriptors and
escaped snapshots of 128 KiB and 128 KiB plus one byte. Public reads
and canonical snapshots agreed across builds on 2,932 successes and
148 expected rejections. No accessor ran. The existing 39 JSON fixtures
also agreed on all 28,473 combinations of values and byte budgets.

The existing 15 GUI cases and six operation cases also matched across
Rust, Node and C#. Chrome confirmed both the local worker and offline
Wasm draft cases. These checks cover functionality. Timing results
apply to the installed Node packages with local in-memory state on
this Mac. We did not time downstream products or other platforms.

## 2026-12-30 — Node CPU per inventory and review task

The [previous tail study](#2026-12-30--reservation-tails-and-review-tasks)
left open how much CPU the Node main thread spends on each task.
We compared the previous installed SDK A (`c74c55aef73e`) with B
(`8a2bbd38d060`) using the same Release worker (`d3bf26082fce`).
These are SHA-256 prefixes of local 0.5.2 builds on the working tree
at `a39eaab`, macOS arm64, Apple M2, Node 24.6.0 and Rust 1.98.0.
All four workloads used sequential v2. Each offline installation matched
its tarball before measurement.

### What changed

- The [private operation host](../../packages/javascript/src/node/operation-host.ts)
  forwards the named inputs that the SDK already checked, detached and
  froze for this invocation. The [public transport](../../packages/javascript/src/node/transport.ts)
  still validates and copies caller inputs. Single inputs and source text
  retain their NUL checks. The complete start line now goes to stdin as
  UTF-8, with the same 128 KiB limit including escapes and the newline.
- [Observation capture](../../packages/javascript/src/agent/data.ts)
  reuses each record's validated field names. Possible index keys use
  the detached record's enumeration order. Every call still reads and
  freezes fresh application evidence.
- [Public control reads](../../packages/javascript/src/agent/registered-evidence.ts)
  can skip a discarded JSON string when a conservative bound proves
  that the rows fit. Canonical snapshots always serialize. Large reads and
  arrays with a serialization hook keep the exact byte check.

### CPU inside one invocation

An isolated measurement adapter recorded Darwin `CLOCK_THREAD_CPUTIME_ID`
at stage boundaries in temporary copies of both installed SDKs. This
includes Node, the application callbacks and system calls on that
thread. Worker CPU, other threads and time off CPU are outside the
measurement. “Fixed” counts stages that occur once per invocation.
Their duration can vary with input size, observation cost and number of
listeners. Each Effect covers request decoding, dispatch, reply submission
and stream processing up to the next frame. The corresponding first
interval belongs to the start line. Stock tasks were discovered before
timing. Review tasks included discovery inside the call.

Each workload had eight sets of AB and BA, 15,616 steady pairs in all.
The table shows mean stage times in µs for calls
ranked 49–51% by **total CPU** in each build. Every column uses the same
calls for all its stages. The comparison includes probe cost. The
median of the per-run median intervals between adjacent markers was
0.166 µs.

| Stage | Reserve A → B | Complete review A → B |
| --- | ---: | ---: |
| Session, discovery and planning | 6.16 → 6.20 | 7.70 → 7.36 |
| Before and after observations | 4.61 → 4.21 | 21.26 → 18.62 |
| Grants, arguments and worker setup | 5.90 → 5.00 | 7.02 → 6.48 |
| Start line through first frame arrival | 17.89 → 16.39 | 19.24 → 17.64 |
| Terminal frame and scope checks | 6.05 → 6.10 | 6.56 → 6.34 |
| Detach, retire signals and park | 5.81 → 5.84 | 18.09 → 17.92 |
| Report validation and handoff | 5.39 → 5.35 | 5.64 → 5.55 |
| Application verification and delivery | 7.62 → 7.58 | 9.23 → 9.08 |
| **Once per invocation** | 59.42 → 56.67 | 94.73 → 88.97 |
| All Effects | 52.95 → 52.94 | 103.27 → 102.07 |
| **Whole invocation** | 112.37 → 109.61 | 198.00 → 191.04 |

We also summed the fixed stages **within each call** and took the
median of the paired B − A differences across all steady pairs. Reads
and reservations saved 1.46 and 2.33 µs. Reading and completing a review
saved 4.04 and 4.46 µs. All eight sets agreed on the direction in each
workload. Separate start-line trials found a higher cost inside the
stream write and a larger reduction in encoding before it. Review
handlers also read controls during Effects, so their savings extend
beyond the fixed stages.

### Independent installed comparisons

We repeated the [installed comparison](#installed-host-comparisons)
in three batches on unmodified installations. One recorded main-thread
CPU only at the entry and return of each call. Two elapsed-time batches
loaded no CPU probe. We rotated AB, BA, AA and BB in each of 16 sets.
The same-build columns combine AA and reversed BB. Each trial
discarded 128 pairs and retained 1,024. There are 31,232 mixed and
31,232 same-build pairs per task per pass at calls 3–63. Brackets
resample complete sets 10,000 times with replacement (95%, seed
`0x4c455345`). Paired differences compare adjacent calls. Percentile
differences compare independently ranked arms. All timings are µs.

| Main-thread CPU | p50 A → B | Paired Δ | Paired Δ (%) | Same-build paired Δ | Sets saving CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | 70.08 → 68.71 | −1.25 [−1.33, −1.21] | −1.93 [−2.05, −1.83] | +0.04 | 16/16 |
| Reserve | 97.08 → 94.88 | −2.00 [−2.08, −1.92] | −2.22 [−2.33, −2.12] | 0.00 | 16/16 |
| Read review | 113.46 → 108.83 | −4.50 [−4.58, −4.42] | −4.19 [−4.29, −4.09] | 0.00 | 16/16 |
| Complete review | 171.38 → 165.33 | −5.75 [−5.96, −5.58] | −3.57 [−3.66, −3.48] | −0.04 | 16/16 |

| Elapsed time | p50 A → B | p95 A → B | Δ p95 | Same-build Δ p95 | Paired Δ |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | 121.33 → 119.46 | 323.96 → 319.83 | −4.12 [−11.00, +2.46] | −2.13 | −1.58 [−1.79, −1.42] |
| Reserve | 160.50 → 156.88 | 445.75 → 439.08 | −6.67 [−12.79, +1.38] | +1.96 | −2.58 [−2.92, −2.38] |
| Read review | 171.04 → 165.73 | 463.79 → 456.54 | −7.25 [−15.71, +4.13] | −6.33 | −5.00 [−5.38, −4.71] |
| Complete review | 261.71 → 254.13 | 652.25 → 643.83 | −8.42 [−25.54, +4.71] | +17.17 | −6.83 [−7.25, −6.46] |

We then changed the order of workloads and comparisons and repeated
the elapsed-time measurement.

| Elapsed time | p50 A → B | p95 A → B | Δ p95 | Same-build Δ p95 | Paired Δ |
| --- | ---: | ---: | ---: | ---: | ---: |
| Read stock | 107.00 → 105.25 | 266.92 → 262.67 | −4.25 [−10.67, +3.63] | −2.92 | −1.42 [−1.50, −1.33] |
| Reserve | 147.83 → 144.88 | 362.00 → 358.54 | −3.46 [−11.42, +3.96] | +2.83 | −2.21 [−2.33, −2.08] |
| Read review | 165.21 → 159.85 | 444.21 → 427.04 | −17.17 [−29.33, −7.42] | −1.13 | −5.08 [−5.42, −4.83] |
| Complete review | 258.58 → 250.46 | 702.50 → 695.00 | −7.50 [−21.71, +4.00] | +24.50 | −6.63 [−7.21, −6.17] |

All 16 sets in each batch favored B on the median paired difference for
every workload. Matching the same slot in consecutive lifetimes with
opposite call orders gave 2.17 µs less CPU for reservations and 5.85 µs
less for completions. Including launches, first reuses and retirements
also lowered the elapsed p50 for all four tasks in both batches.

The two write workloads still have elapsed p95 intervals that include
zero. Even two copies of the same build gave completion p95 differences
of +17.17 and +24.50 µs. These measurements support lower typical CPU
and elapsed time. They leave the size and direction of any change to
write tail latency open.

Both builds returned byte-identical VM reports for all four workloads.
Stock reads retained 9,998 Fuel, reservations 9,988, review reads 9,998
and completions 9,983. We checked the ledger or the button and record
after every invocation. Reads made no changes. Writes left one
reservation or one click and one completion. Each worker compiled on
the first call, reused the program for 63 calls and exited cleanly.
The [stock](../../consumer/javascript/tests/worker-reuse.test.mjs)
and [review](../../consumer/javascript/tests/context-bound-tasks.test.mjs)
regressions additionally checked revocation, cancellation, lost replies
and old visits in separate installations. Both passed the same 62 tests.
A separate capture check matched both builds on 28,473 combinations
of values and byte limits from 39 local JSON fixtures. The applications used local
records. No installed downstream GUI or other platform was measured.

## 2026-12-30 — Reservation tails and review tasks

The **+6.67 µs** rise in v2 reservation p95 did not repeat consistently
across two new batches. Thread traces show that scheduling contributes
to long calls. The original batch lacks thread states, so we cannot
assign its difference to scheduling or rule out a small SDK regression.
This investigation left both the SDK and worker unchanged.

### Replaying the original observation

The [two local 0.5.2 packages](#2026-12-30--task-grants-and-balanced-worker-lifetimes)
were A (`e9ec4049bcc5`) and B (`c74c55aef73e`). Both used the same
Release worker (`d3bf26082fce`) on macOS arm64, Apple M2, Node 24.6.0
and Rust 1.98.0. These are SHA-256 prefixes. Both arms ran sequential v2.
B changed challenge and grant checks.

The [order split](../../benchmarks/worker-reuse/README.md#trace-a-shift-in-the-pooled-p95)
recovered rank 29,671 in each sorted arm. Of 31,232 pairs, 917
exceeded A's 293,542 ns threshold on both sides, 644 on A alone
and 696 on B alone. The difference of 52 calls is
0.17 percentage points. One of the 16 sets contributed 34 of those 52.
Leaving out that set would give +2.92 µs. All sets remain in the result.

With A supplied first, the p95 difference was +2.29 µs. With B
supplied first, putting A back in the baseline column gave −0.67 µs.
A's own p95 in those groups was 239.50 and 335.75 µs. Pooling changes
which observations set the percentile. The two group differences
cannot be averaged to recover the combined difference.

### Installed host comparisons

Each row uses 16 sets of AB, BA, AA and BB, rotating the comparison
order. Each trial discards 128 pairs and keeps 1,024. We report 31,232
mixed-build pairs and as many same-build controls at calls 3–63.
The first caller alternates within each 64-call lifetime and the launch
order balances over four lifetimes. Each arm has its own worker.
Brackets give 95% intervals from 10,000 draws of whole sets with
replacement (seed `0x4c455345`). The same-build column reports the
p95 difference between two copies of the same build, pooling AA and
reversed BB. All times are µs.

| Workload | A → B p50 | A → B p95 | Δ p95 [95% interval] | Same-build Δ p95 | Sets with lower B p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Original reservation | 139.33 → 138.88 | 293.54 → 300.21 | +6.67 [−3.17, +16.04] | −4.83 | 6/16 |
| Reservation repeat | 187.54 → 186.98 | 671.54 → 663.96 | −7.58 [−32.96, +10.87] | −4.25 | 8/16 |
| Reservation confirmation | 154.38 → 154.50 | 388.50 → 388.88 | +0.38 [−6.50, +7.88] | +1.17 | 8/16 |
| Reservation alongside review | 190.67 → 190.42 | 722.08 → 728.54 | +6.46 [−35.75, +31.00] | −15.50 | 6/16 |
| Complete review | 318.10 → 317.71 | 1210.38 → 1210.67 | +0.29 [−59.25, +32.29] | −19.29 | 8/16 |

The [inventory driver](../../benchmarks/worker-reuse/measure.mjs)
times invocation of the discovered task with a fresh ledger. Every
reservation took two Effects, left one reservation and returned the
expected balance and remaining Fuel. The confirmation ran the same
driver with the comparison order rotated again. We kept the batches
separate. Their absolute timings moved substantially even for A.

Including launches, first reuse and retirement gives 32,768 mixed
pairs per batch. The p95 differences were −15.58 µs [−52.46, +16.38]
for the repeat and −3.83 µs [−11.54, +4.13] for the confirmation.

We also grouped steady calls by position within each lifetime. In slots
54–63, the original +19.92 µs [−1.50, +29.38] became +2.29 µs
[−30.46, +33.33] and −4.29 µs [−25.21, +15.25]. We found no
consistent slowdown approaching retirement.

For the last two rows we alternated separate runs of reservations
and the [independent review application](../../consumer/javascript/tests/context-bound-tasks.test.mjs).
A local measurement adapter forwarded each fresh
[page binding](../../consumer/javascript/agent/review-tasks.mjs)
to the same sequential host on that arm after the prior call ended. The
review timer included [task discovery](../../consumer/javascript/agent/direct-tasks.mjs),
inspection, completion and confirmation. The host verified a
matching object receipt. Outside the timer we checked three Effects,
one completion, a disabled button with one click and the matching
`done` record. The application used in-memory records and a real worker.
Compare builds within a row because the timing boundaries differ.

### What the scheduler trace can explain

In a separate diagnostic run, four Instruments captures (AB, BA, BA,
AB) covered 3,904 steady pairs. We intersected full invocations with
continuous Node main-thread states. Across 544 clock markers the
widest alignment interval was 1.042 µs. Running, runnable or preempted,
blocked and interrupted time sum to each invocation's elapsed time.
The table shows mean increases in µs from the middle (49–51%) to the
tail (94–96%), ranking full calls separately for each build.

| SDK | Wall | Running | Runnable or preempted | Blocked | Interrupted |
| --- | ---: | ---: | ---: | ---: | ---: |
| A | 453.89 | 269.28 | 148.08 | 28.46 | 8.07 |
| B | 483.44 | 292.07 | 160.57 | 22.87 | 7.95 |

Ready time and preemption accounted for about 33% of the increase on
both builds. For the slowest 2% they accounted for about 69% of elapsed
time. In each build, 75 of 78 calls near p95 spent some time on an
efficiency core. The share of Node running time on those cores
rose from 8.5–9.4% in the middle to 70.7–71.8% near p95. Running time
includes Node, the application and instrumentation. Blocked time
can include work by the Rust peer.

The traced p95s were 715.00 and 751.33 µs. Subtracting only Node's
runnable and preempted intervals **from each call** and ranking again
gave 544.42 and 544.58 µs. That changes the ranks. The four individual
differences after subtraction ranged from −11.04 to +24.75 µs.
The calculation leaves worker scheduling and any overlap with Node
unresolved. The fourth capture replaced a failed trace export.
The failed attempt's p95s were 4,951.13 and 4,803.00 µs. Including
its wall times in place of the repeat gives +60.21 µs with no valid
thread breakdown for that comparison. No traced calls enter the
installed comparisons.

## 2026-12-30 — Stock task switches and program reuse

On this Mac, **two consecutive calls** were the first measured length
at which both kinds of warm task sequence usually took less time in
sequential v2. With one call per task, v2 compiled every time. In this
equal mix of reads and reservations the first clear decrease in overall
p95 appeared at three calls. This does not predict a threshold for
other applications.

We used [the installed B package and Release worker](#2026-12-30--task-grants-and-balanced-worker-lifetimes)
in both modes. One task host per mode alternated runs of stock reads
and reservations. Every call still used the generated binding, current
grants, an independent inventory and the same receipt, readback, result
and Fuel checks. Each [length](../../benchmarks/worker-reuse/README.md#repeat-a-task-before-switching)
ran eight times in each task order. Each run discarded 128 pairs per task,
then kept 1,024 per task. We rotated the order of lengths across sets.

Each row has 32,768 pairs, including 512 launches per mode. Read and
reserve columns give the median relative change in **summed invocation
time per complete sequence** with no launch in it. The last two columns
use every call, including partial sequences, launches and retirement.
The total uses the ratio of sums. The p95 difference subtracts v1 from
v2. Brackets resample the eight complete sets, keeping task orders and
modes together (10,000 draws, 95%, seed `0x4c455345`).

| Calls before switch | v2 hits | Warm read (%) | Warm reserve (%) | Total change (%) | Δ p95 (µs) |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 0 | +0.71 | +0.22 | +0.10 [−1.03, +1.44] | +1.04 [−8.37, +11.54] |
| 2 | 16,384 | −0.56 | −1.65 | −0.94 [−1.45, −0.39] | −2.96 [−11.71, +4.58] |
| 3 | 21,488 | −1.41 | −2.76 | −2.21 [−3.21, −1.44] | −7.75 [−23.83, −1.58] |
| 4 | 24,576 | −1.71 | −3.23 | −3.91 [−6.27, −2.17] | −14.42 [−26.54, −3.42] |
| 5 | 25,808 | −2.32 | −3.81 | −2.94 [−4.56, −1.77] | −6.96 [−17.50, +0.79] |
| 8 | 28,672 | −2.68 | −4.71 | −3.88 [−4.42, −3.34] | −28.13 [−33.00, −15.04] |
| 16 | 30,720 | −2.80 | −4.88 | −8.27 [−12.84, −4.17] | −23.92 [−35.38, −14.54] |
| 32 | 31,744 | −4.44 | −4.78 | −3.64 [−4.36, −3.06] | −9.79 [−27.96, −5.75] |

For three calls, a run has 342 sequences per task. The 64-call process
limit cuts some sequences short. The worker reported 352 compilations
for one task and 353 for the other, reversing with the task order.
We counted each launch only once, including launches at a switch.

At two calls, the total change for reads alone was −0.36% [−1.61, +0.82]
and for reservations −1.36% [−2.19, −0.41]. Longer runs were sensitive
to slow calls. Two of the eight sets at length 16 fell by 14.7% and
20.7%, while the other six fell by 2.6–5.7%. The length-five p95
interval still includes zero. We kept the original call order, explicit
reuse selection and process limits. The benchmark makes no decision
about reordering real application operations.

## 2026-12-30 — Task grants and balanced worker lifetimes

We continued from the [stream exit trial](#2026-12-30--node-stream-exit-and-first-promise)
on macOS arm64, Apple M2, Node 24.6.0 and Rust 1.98.0. Three locally
packed 0.5.2 SDKs on a dirty `a39eaab` used the same Release worker
(`d3bf26082fce`). A was the previous candidate (`e9ec4049bcc5`).
M (`74c45aa75434`) checked for duplicate challenges by testing whether
insertion grew the worker's private set. B (`c74c55aef73e`) also reused
the capability index for the task's initial and final checks. These
identifiers are SHA-256 prefixes of local artifacts.

### What the SDK still checks

The [task host](../../packages/javascript/src/node/task-host.ts)
retains only the positions of declared capabilities. Each check reads
the current list and rejects unknown or repeated entries. Execution
admission still takes its own detached snapshot. The [challenge check](../../packages/javascript/src/node/worker-protocol.ts)
validates the entire value before insertion. A duplicate stays consumed.

Across 1,536 installed inventory calls, each version and build ran
128 reads and 128 reservations. A read still asked for live grants six
times and a reservation ten times. Inserts of grant names per invocation
fell from 3 to 1 and from 6 to 2 respectively. A made 258 separate
challenge lookups in each read run and 386 in each reservation run.
M and B removed those lookups with the same insertion counts. Counts
were collected separately from latency.

Both A and B passed 30 [real worker tests](../../consumer/javascript/tests/worker-reuse.test.mjs)
and 20 local checks moving interrupted work to call 64. Cancellation,
revocation and reply loss retained zero writes before commit or one
after it. A fresh read could not collect an old reply or repeat a write.
The independent SDK checks passed 126/126 on B. A and M failed only
the new work-count assertions (three and two respectively).

### Where time changed

We repeated the [invocation probe](../../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
with the timing worker `e079941c169d` in 16 sets. Each set rotated four
independent installations (A, M, another A and B) using the same driver,
stock tasks and probe order within a set. The comparison uses **15,616
calls per build, task and mode** at slots 3–63. We summed intervals on
each call before computing medians. Brackets resample complete sets as
in the uninstrumented comparison below.

| Task | M − A request and report checks (ns) | B − M planning and delivery (ns) | B − A planning and delivery (ns) |
| --- | ---: | ---: | ---: |
| v1 read | −41 [−125, +125] | −124 [−376, +291] | 0 [−332, +459] |
| v1 reserve | −123 [−335, +210] | −543 [−1,125, −292] | −459 [−833, −251] |
| v2 read | 0 [−125, +127] | −124 [−292, +167] | +1 [−291, +418] |
| v2 reserve | −125 [−331, +208] | −500 [−1,084, −249] | −458 [−709, −333] |

Request time here is Node time outside JSON and handler intervals,
including reply preparation. The report interval is `envelope_check_ns`.
These clocks include the challenge checks and cannot isolate their
cost. Removing one lookup per accepted challenge had no clear timing
effect. The more repeatable change was on reservations, in `plan_ns`
plus `deliver_ns`. Those intervals include the checks before execution
and after verification. The corresponding same-build median differences
were +250 ns (v1) and +207 ns (v2), both with intervals spanning zero.

Instrumented Effect p95 rose by 16.46 µs and 12.54 µs on v1 and v2
reads respectively. On the two reservation Effects the changes were
−19.83 and −16.83 µs for v1, −14.83 and −13.63 µs for v2. Only the
first v1 reservation Effect had an interval excluding zero. We used
the uninstrumented calls below to assess the end-to-end outcome.

We separately paired 16,384 creations of the inventory host, including
binding and local discovery checks, with no child process. The median
went from 37.750 to 37.792 µs. The p95 change was +1.00 µs [−0.42,
+2.71]. These times exclude package installation, module import and
closing the host.

### Installed task latency

The [paired driver](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds)
now balances the first caller in each slot. We ran 16 sets of AB, BA,
AA and BB in both modes, rotating the order of comparisons. Each run
discarded 128 pairs per task and retained 1,024. Each row below has
31,232 paired calls at slots 3–63 and as many same-build controls.
Brackets give 95% intervals from 10,000 matched draws of whole sets
with seed `0x4c455345`. The percentage is the median of individual
relative changes. The p95 difference uses the two pooled distributions.

| Task | A → B p50 (µs) | Paired change (%) | A → B p95 (µs) | Δ p95 (µs) | Same-build Δ p95 (µs) |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | 110.25 → 110.17 | −0.21 [−0.33, −0.10] | 245.88 → 247.17 | +1.29 [−3.54, +7.71] | −7.46 |
| v1 reserve | 145.50 → 144.75 | −0.43 [−0.66, −0.23] | 304.96 → 300.83 | −4.13 [−13.67, +3.25] | +0.79 |
| v2 read | 106.92 → 106.67 | −0.19 [−0.34, −0.04] | 255.75 → 256.42 | +0.67 [−8.50, +6.79] | −0.88 |
| v2 reserve | 139.33 → 138.88 | −0.28 [−0.56, +0.03] | 293.54 → 300.21 | +6.67 [−3.17, +16.04] | −4.83 |

The largest observed steady p95 increase was on v2 reservations.
All four intervals include zero, both here and with launches and
retirement included. Each task had 512 launch pairs. Even with the
same build on both sides, going second at launch saved a median
12.2–12.9% relative to going first. The v1 read launch paired change
was +1.36% against +1.88% in the same-build control. The data support
less repeated work and a small typical gain on this Mac. Startup and
tail latency remain unresolved.

## 2026-12-30 — Node stream exit and first promise

The [previous stream mark](#2026-12-30--node-stock-return-path) followed
the SDK listener, while Node was still inside its stream callback.
The [resume probe](../../benchmarks/effect-exchange/README.md#locate-the-first-promise-job)
now separates the driver's chunk capture, the rest of the callback,
intervening ticks, gaps between callbacks and the promise jobs through
entry to the final grant check. The narrower interval here runs from
the owning callback's `after` hook to the first promise's `before` hook.

### Time on and off CPU

On macOS arm64 (Apple M2, Node 24.6.0, Rust 1.98.0), we used two
Instruments captures of the baseline Node main thread. They covered
six and ten rounds of all four inventory task and reuse combinations.
The feature worker was `e079941c169d`. We matched all 6,144 Effects
to their request reads and reply writes, including the last invocation.
Call slots 3–63 gave 5,856 ordinary intervals. We used 360 bracketed
`lseek` markers against `/dev/null` and the monotonic clock to align the
traces within ±276 ns. Expanding and shrinking the interval boundaries
by that allowance left the measured aggregate preemption time unchanged.

The optional CLI records wall durations. For the CPU split we retained
the absolute `hrtime` bounds in a local driver and captured Thread
Activity and System Call Trace for the Node process. Between rounds,
we bracketed `CLOCK_UPTIME_RAW` reads with `hrtime` and the unique
seek offsets with that native clock. We intersected the offset bounds
and used their midpoint. Each request needed a unique read and write
of the expected size in order, continuous main-thread states and an
exact sum of state durations equal to its measured interval.

| Interval or rank band | Effects | Mean wall (µs) | Running | Ready or preempted | Interrupted |
| --- | ---: | ---: | ---: | ---: | ---: |
| All ordinary exits | 5,856 | 1.343 | 95.65% | 3.79% | 0.56% |
| Middle of the whole Effect | 114 | 1.010 | 99.31% | 0.00% | 0.69% |
| Near p95 of the whole Effect | 114 | 4.321 | 92.88% | 4.44% | 2.68% |
| Near p95 of the exit interval | 114 | 3.388 | 99.79% | 0.00% | 0.21% |
| Slowest 2% of the exit interval | 120 | 11.576 | 76.17% | 21.45% | 2.39% |

Each percentage divides accumulated state time by accumulated wall time
in that row. We ranked each operation and version separately, taking
49–51%, 94–96% or 98–100% before pooling. The ordinary interval itself
had a 0.917 µs median and 3.375 µs p95. No blocking or runnable waits
were recorded. Preemption affected 24 intervals and interrupts affected
38, with overlap. Preemption's share varied from 6.55% to 1.03% across
the two captures. Running includes Node, V8, callbacks and the observers.
These measurements cannot isolate pure runtime CPU cost.

By the **same whole Effect ranks**, the extra 3.31 µs in this narrower
interval comprised 3.01 µs running, 0.19 µs preempted and 0.11 µs
interrupted. A second view of the same increase gives 1.10 µs inside
ticks and 2.21 µs between callbacks. These two views overlap. The
[earlier 3.34 µs](#2026-12-30--node-stock-return-path) used a different
start, sample and selection rule.

A separate observation of 768 Effects identified one `maybeReadMore_`
tick per request in this Node build. We left stream draining and the
order of promise jobs intact. Another 11,712 ordinary intervals with
bracketed native thread CPU clocks averaged 1.44 µs of CPU over a
1.54 µs midpoint window. That probe shifts the boundaries and adds
work. The signed difference includes measurement error and interrupts.
We used the trace for the scheduler breakdown.

### What changed before the stream exits

The [operation host](../../packages/javascript/src/node/operation-host.ts)
used to attach a rejection handler to every dispatch. It now handles
failures inside dispatch and defers cancellation by the same one promise
turn, using the original request's scope. The result and final permission
checks still run separately. No changes to worker code, stream reads,
permissions or public types were needed for this comparison.

The baseline and candidate were two installed 0.5.2 packages on
`a39eaab`, SHA-256 prefixes `ddb49d2a3d96` (A) and `e9ec4049bcc5` (B).
Only `dist/node/operation-host.js` differed. V8 promise hooks counted
three initializations on A and two on B between synchronous method
return and listener return in all 12,288 pairs. Both recorded one
more initialization and four jobs through the final check. Two copies
of A gave identical counts. This count check was separate from timing.

In 16 alternating AB/BA runs with the resume hooks, each row had
15,616 steady pairs. The median paired change was −83 to −42 ns
between result grant entry and listener return. From callback exit to
the first promise it was **zero in all six rows**. The latter interval
grew by 0.79 µs on A and 0.81 µs on B between each build's own middle
and tail Effect bands across 96 cases. Only six cases met the old
15–23 µs dispatch criterion on A. In that subset the increase was
1.96 µs on A and 2.49 µs on B. Those selected tails are sensitive to
the observers, load and different Effect ranks.

One further trace of B separated the interval around its single
`maybeReadMore_` tick. Of 3,072 verified Effects, 2,928 were ordinary.
They averaged 0.440 µs to enter the tick, 0.444 µs inside it and
0.245 µs to enter the first promise. The main thread ran for 99.0%
of that interval. This trace had a different load and extra tick
markers. Comparing it directly to A's trace would overstate any gain.

### Installed stock tasks without resume hooks

Each comparison rotated AB, BA, AA and BB in 16 sets with 128 warmups
and 1,024 pairs per run. Each row covers 31,232 pairs from calls 3–63
plus the same number of same-build controls. We resampled whole sets
10,000 times with seed `0x4c455345`. Brackets give the per-row 95%
interval for B − A. All times below use µs except the paired median
of the return interval, shown in ns. Deltas use unrounded data.

| Effect | Return paired median (ns) | A return p95 | B return p95 | Δ return p95 | Same-build Δ return p95 | Δ whole Effect p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 available | −41 | 4.750 | 4.625 | −0.125 [−0.542, 0.000] | 0.000 | −0.38 [−4.12, +1.38] |
| v1 reserve | −42 | 4.583 | 4.541 | −0.042 [−0.166, +0.250] | 0.000 | +0.17 [−4.50, +2.17] |
| v1 remaining | −41 | 4.083 | 4.000 | −0.083 [−0.293, +0.083] | 0.000 | −0.58 [−3.50, +1.33] |
| v2 available | −41 | 4.667 | 4.458 | −0.209 [−0.291, −0.083] | +0.041 | −0.50 [−2.33, +1.04] |
| v2 reserve | −1 | 4.417 | 4.333 | −0.084 [−0.208, +0.042] | 0.000 | +0.88 [−0.96, +1.96] |
| v2 remaining | −41 | 3.916 | 3.834 | −0.082 [−0.251, 0.000] | 0.000 | +0.83 [−0.54, +2.83] |

All six return p95s fell. Only v2 available had an interval strictly
below zero. The −1 ns median for v2 reserve is below a single clock
tick. All return p99 and whole Effect p95 intervals included zero.

The normal worker (`d3bf26082fce`) ran the same generated
`read_stock` and `reserve_stock` tasks without any phase clocks. Each
invocation checked the result, Effect count, verification and stock
ledger. The last column includes launch, first reuse and retirement.

| Verified task | A p95 | B p95 | Δ p95 | Same-build Δ p95 | Δ p95, all calls |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | 325.79 | 323.75 | −2.04 [−8.79, +3.83] | +6.46 | −2.37 [−11.25, +3.13] |
| v1 reserve | 402.63 | 401.00 | −1.63 [−10.71, +6.79] | +0.25 | +2.08 [−9.13, +15.50] |
| v2 read | 233.83 | 229.63 | −4.21 [−10.96, +1.13] | +5.08 | −4.25 [−10.50, +4.83] |
| v2 reserve | 275.42 | 274.96 | −0.46 [−6.12, +7.96] | −2.12 | +0.21 [−10.67, +9.42] |

All four steady task p95s fell slightly. Their intervals all included
zero, as did the intervals across all slots. In a separate eight-set
repeat (15,616 ordinary pairs per row), all six paired return medians
fell by 41–42 ns and the six return p95s fell by 41–125 ns. That
supports a small saving before callback exit. It does not establish a
faster first promise or a repeatable end-to-end tail improvement.

### Check the worker boundary separately

The first comparison also showed a regression signal on v1 reserve.
Launch p95 went from 4.509 to 5.065 ms. It rose in all 16 sets. The
[usual paired order](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds)
alternates on each call. With an even lifetime of 64, the same side
always starts first within a process. Reversing which package ran on
each side across processes did not remove this effect.

We repeated eight sets in that order, then changed **only the order in
a diagnostic driver**. In eight sets we alternated the starting side
each lifetime. In eight more we repeated a four-lifetime ABBA order.
Each process gave both sides eight first launches and eight second
launches. All runs used the same workers, installed packages, warmups,
stock assertions and call counts.

| v1 reserve, Δ p95 (µs) | Launch | Call 64 | Call 64 plus next launch |
| --- | ---: | ---: | ---: |
| Original, 16 sets | +557 [+138, +1,498] | +71 [+5, +146] | +509 [+121, +1,663] |
| Repeat, 8 sets | +695 [−307, +1,298] | +85 [−37, +157] | +967 [+108, +1,463] |
| Alternating lifetimes, 8 sets | +203 [−108, +746] | −63 [−150, +62] | +190 [−74, +690] |
| ABBA lifetimes, 8 sets | −573 [−1,205, +738] | +229 [−96, +713] | +318 [−1,126, +1,051] |
| Balanced orders pooled, 16 sets | +9 [−646, +440] | −26 [−99, +156] | +171 [−917, +801] |

Across the balanced orders the same-package controls took a median
13.9% longer in first position at launch and 29.0% less at retirement.
Matching the same ordinal and position across packages gave 512 pairs
for each endpoint and 480 adjacent retirement and launch pairs. The
initial regression was sensitive to order. The wide intervals still
allow a cold-start penalty. We left worker startup and retirement
unchanged.

### Checks on cancellation and late completion

The [task host tests](../../packages/javascript/test/task-host.test.mjs)
keep the final decision on the fourth microtask after a synchronous
commit. Losing permission there leaves one write and an uncertain
reply. Cancellation withholds the reply. A rejected stream write
still cancels on its original turn. A deferred error from a completed
write cannot cancel another task on the same host.

For each installed package, 30 [worker reuse tests](../../consumer/javascript/tests/worker-reuse.test.mjs)
and 20 additional checks at slot 64 passed with the real worker. They
covered revocation, cancellation before and after commit, a lost reply
and a fresh read with old work still outstanding. The ledger showed
zero writes before commit or one after it, with no automatic repeat.
These results cover local inventory tasks on this Mac. They do not
establish timings for other platforms, Node versions or applications.

## 2026-12-30 — Node stock return path

The [earlier 7.54 µs](#2026-12-30--node-stock-dispatch) was an increase
from the middle to the tail of the **whole Effect**. It averaged the
return interval on ranks 94–96% minus ranks 49–51% in 16 of 96 cases
where dispatch grew by 15–23 µs. The previous second build, now our
baseline A, gave 7.97 µs in 20 such cases. Neither number measures
the p95 of a promise continuation.

### From the stock method to the first continuation

We used local installations of A on macOS arm64 (Apple M2, Node
24.6.0, Rust 1.98.0). Each diagnostic alternated two copies over
16 runs of the same read and reservation tasks. We ranked 976 calls
per operation and mode in each run, separately for each installation.

With private marks in one copy, 42 of 96 cases met the dispatch
criterion in the regular copy. Return time grew by 8.12 µs on average
in those cases. With the extra marks it grew by 11.08 µs, including
3.75 µs from the last listener mark to task resumption.
The marks raised the paired median return time in all 96 comparisons.
The median of the increases was 0.88 µs. We did not use these marks to measure gains.

A separate run observed entry to V8 promise jobs. The 31 qualifying
cases gave an 11.18 µs increase in the marked copy, broken down
below before rounding each line.

| Portion of the return | Increase (µs) |
| --- | ---: |
| Method return through result handling and the listener's last mark | 2.93 |
| Last listener mark to the first promise job | 3.34 |
| First two jobs and entry into the task continuation | 0.84 |
| Task resumption to the host's final permission check | 0.47 |
| Final check, receipt and routing up to encoding | 3.61 |

A third run with Node async hooks saw one `TickObject` before the first
promise job in all 110,592 marked Effects, including warmup. Across all
96 cases the extra time before that job comprised 0.88 µs through the
end of the stream callback, 0.23 µs inside the tick and 0.73 µs between
callbacks. The gaps include instrumentation and possible scheduling.
The runs had different loads and ranks. They locate the largest single
gap before the first job, without assigning a CPU cost to it or dividing
up the original 7.54 µs by extrapolation.

### Work removed from live checks and replies

The [operation host](../../packages/javascript/src/node/operation-host.ts)
indexes declared capability names once. Each check still reads all live
entries, including duplicates or unknown names after a valid grant.
Up to 32 distinct names use a fresh local bit mask per check. Larger
custom registries retain the set path. Admission and final delivery
still use independent snapshots. The [transport](../../packages/javascript/src/node/transport.ts)
shares a fixed list of field names and checks each scope's shape once
per boundary. Both active and pending scopes, session, serial and the
exact envelope are still checked. Promise order and deadlines are
unchanged.

We dropped a separate change to the exact-field loop. In an eight-set
trial its paired median return time was flat on most rows and all three
v1 Effect p95s rose by 2.79–7.21 µs. We repacked the retained build
and compared its bytes with the package from before that trial.

### Installed stock comparison

Two 0.5.2 SDK archives based on `a39eaab` used the same sequential
worker and [generated inventory tasks](../../consumer/javascript/agent/stock-tasks.mjs).
A was `012290623a50`, B was `ddb49d2a3d96` (SHA-256 prefixes).
Only the two Node modules above differed in the packages.

With [four benchmark intervals](../../benchmarks/effect-exchange/README.md#follow-a-stock-method-back-to-the-worker)
on both sides of 16 alternating AB/BA runs, 29 of 96 cases met the
15–23 µs dispatch criterion on A. For those 29 cases, the tail increase
uses A's own Effect ranks. The other columns cover **all** 15,616
steady pairs per operation and version. Ranges run from the smallest
to largest of the six medians. These medians do not add.

| Return interval | A tail increase (µs) | A median (ns) | Paired B − A median (ns) |
| --- | ---: | ---: | ---: |
| Method return to result grant entry | 0.90 | 292–375 | 0 |
| Result grant entry through request listener | 1.43 | 500–542 | −42 to 0 |
| Stream mark to final grant entry | 3.43 | 1,125–1,333 | 0 |
| Final grant entry to encoding | 2.70 | 708–1,000 | −83 to −42 |

The total increase for those 29 cases was 8.46 µs on A and 8.63 µs on
B's independently ranked exchanges. Selection on A and measurement
overhead make that difference unsuitable for estimating the speedup.
The median savings were in the grant and reply windows. The interval
that includes waiting for resumption had zero median paired change.

For the main comparison we removed these extra marks. Each of 16 sets
rotated AB, BA, AA and BB, with 128 warmups and 1,024 pairs per run.
Each row uses 31,232 mixed pairs on calls 3–63 and the same number of
same-build controls. The time columns below use µs and differences use
unrounded samples. The intervals come from 10,000 paired bootstrap
draws of whole sets (seed `0x4c455345`), separately per row. Percentages
are medians of individual paired changes.

| Return only | A p95 | B p95 | B − A [95% interval] | Same-build Δ p95 | Paired median |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 available | 7.13 | 6.88 | −0.25 [−0.46, 0.00] | +0.21 | −3.5% |
| v1 reserve | 5.83 | 5.63 | −0.21 [−0.54, +0.08] | −0.08 | −4.0% |
| v1 remaining | 5.08 | 4.92 | −0.17 [−0.46, +0.04] | −0.08 | −3.9% |
| v2 available | 7.04 | 6.67 | −0.38 [−0.79, −0.04] | +0.13 | −4.1% |
| v2 reserve | 6.67 | 6.46 | −0.21 [−0.42, +0.08] | +0.04 | −3.8% |
| v2 remaining | 5.71 | 5.46 | −0.25 [−0.54, 0.00] | −0.13 | −4.0% |

The paired median saving was 83 ns in every row. The intervals for
the median percentage change were all below zero. Return p95 fell in
both eight-set batches in all six rows. Only v2 available had a pooled
return p95 interval strictly below zero. All return p99 intervals
included zero. Ranking the **complete Effect** instead, A's regular
clocks gave 7.81 µs of extra return time in the 17 cases meeting the
earlier dispatch criterion.

| Whole Effect | A p95 | B p95 | B − A [95% interval] | Same-build Δ p95 |
| --- | ---: | ---: | ---: | ---: |
| v1 available | 96.71 | 95.75 | −0.96 [−4.21, +1.17] | +1.46 |
| v1 reserve | 85.88 | 85.25 | −0.63 [−3.50, +2.25] | −2.21 |
| v1 remaining | 81.21 | 81.08 | −0.13 [−3.17, +2.96] | −0.46 |
| v2 available | 93.00 | 93.88 | +0.88 [−1.58, +3.42] | +3.21 |
| v2 reserve | 94.17 | 95.54 | +1.38 [−0.88, +3.92] | +0.04 |
| v2 remaining | 86.67 | 87.13 | +0.46 [−1.50, +2.00] | −0.04 |

Full Effect p95 rose on v2 and fell on v1. All six intervals included
zero. For v2 reserve, p95 moved by −1.46 µs in the first batch and
+2.33 µs in the second. Comparing mean times in the two builds' own
94–96% bands gave +1.67 µs. Of this, the pipe interval contributed
+0.63 µs, JSON +0.54 µs and the return interval +0.27 µs. These
exchanges can differ from those at the return path's own p95.

| Verified task without phase clocks | A p95 | B p95 | B − A [95% interval] | Same-build Δ p95 |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 428.21 | 429.96 | +1.75 [−5.83, +9.17] | +5.67 |
| v1 reserve | 578.58 | 574.42 | −4.17 [−16.21, +4.54] | −1.13 |
| v2 read | 419.33 | 421.83 | +2.50 [−7.58, +7.87] | +2.92 |
| v2 reserve | 529.46 | 519.96 | −9.50 [−31.83, +6.21] | −1.50 |

Including launch and retirement, the corresponding task p95 changes
were +4.71, −10.25, −3.63 and −13.38 µs. All four intervals included
zero both with and without those slots. The measurable improvement
is in the typical return path. This run cannot establish a consistent
end-to-end tail improvement.

### Independent repeat

We kept the first 16 sets intact and ran eight more after the v2
Effect p95 increases. Each row had 15,616 new mixed pairs and as
many same-build controls. The median return saving was 83–84 ns
across the six rows (4.15–4.55%). Return p95 fell in five rows.
The exception was v2 reserve, up 0.17 µs [−0.29, +0.71].

Full v2 Effect p95 changed by −1.75, +1.38 and −3.37 µs for available,
reserve and remaining. All three intervals included zero. The v2
reservation rose again [−2.21, +4.00], while its same-build control
changed by +2.37 µs. In this run its mean 94–96% exchange band grew
by 1.59 µs, including +2.17 µs in the pipe interval and −1.07 µs in
the return interval. The two runs give different component changes.

Without phase clocks, steady task p95 changed by −3.17, +18.92,
−5.25 and 0.00 µs in the task table's order. All four intervals
included zero. The v1 reservation interval was [−14.58, +26.96] µs.

### Authority, cancellation and delayed replies

On each installed SDK, the [independent worker suite](../../consumer/javascript/tests/worker-reuse.test.mjs)
passed 30 checks. We ran its 20 interrupted reservations again at start
64 on each SDK. Both versions and registry types retained zero extra
writes for cancellation or revocation before commit, one for either
after commit or for reply loss. We counted v2 priming separately. A new
read with new authority saw the correct ledger. Releasing a previous
handler during that read neither supplied its result nor repeated the write.

The [task test](../../packages/javascript/test/task-host.test.mjs)
also recorded replies when a decision arrived four microtasks after
synchronous commit. The allowed control sent `ok` before the fifth microtask.
Cancellation sent no reply. Revocation, a duplicate grant and an unknown
grant each withheld success and sent `uncertain`. All retained one write.
[Transport tests](../../packages/javascript/test/node-transport.test.mjs)
still reject a renamed field, a stale session and a wrong request number.
These observations cover local Node and the stock fixture on this Mac.

## 2026-12-30 — Node stock dispatch

We compared two local builds of the 0.5.2 JavaScript SDK on `a39eaab`
with the [sequential worker](#2026-12-30--direct-input-for-sequential-workers)
held fixed. The machine was an Apple M2 on macOS arm64 with Node 24.6.0
and Rust 1.98.0. The [stock Consumer](../../consumer/javascript/agent/stock-tasks.mjs)
used its generated binding and a new ledger for every task. Every call
checked the verified result, Effect count, Fuel and ledger against the
[inventory fixture](../../fixtures/application-operations/direct-task-outcomes.json).
Reads made no changes. A reservation wrote once and read back its ticket.

### Locating the extra time

The earlier [wait comparison](#2026-12-30--where-stock-effects-wait)
found 15.19–22.79 µs of extra dispatch on the Effect tail. We compared
the 94–96% and 49–51% bands ranked by each operation's **entire exchange**
on calls 3–63. Each difference below uses the same exchanges across its
columns. These are elapsed intervals and include any preemption.

We alternated two installations of the original SDK over 16 runs.
One used the regular exchange clocks. The other added private marks in
the installed task wrapper, registry, operation host and transport.
We checked that the intervals covered exactly the handler window and
that removing the application method reproduced `dispatch_ns` on every
Effect. The extra marks raised the paired median in all 96 combinations
of operation, mode and run, typically by 0.88 µs.

With 15,616 ordinary observations per operation and mode, the pooled
increase under regular clocks was 4.84–7.95 µs. Nine of the 96 individual
comparisons fell in the earlier 15–23 µs range. In those nine, the
average increase was 19.24 µs with regular clocks. The separately ranked
marked runs gave 23.30 µs with the following breakdown.

| Interval in the marked runs | Mean increase (µs) |
| --- | ---: |
| Entry to the task wrapper | 3.01 |
| Step, parameter names, fields and expected values | 3.56 |
| Registry lookup, detached input and scalar conversion | 2.90 |
| Authority setup and live checks including commit and reply | 3.57 |
| Handler context, binding, return and result conversion | 3.00 |
| Return to the stream and resumption of the task and host | 5.15 |
| Receipt and reply validation before encoding | 2.11 |

The synchronous stock method added 0.60 µs outside this total. The
largest single interval within resumption (4.19 µs) includes stream
processing and promise continuations. It cannot isolate JavaScript
execution from time waiting to run. These nine comparisons describe a
subset under varying load. They cannot reconstruct the individual
calls in the earlier run.

### What changed

The direct task host now indexes the parameter names of immutable SDK
declarations once. Custom declarations keep their live lookup. The
private wrapper checks the exact keys of the strictly decoded worker
record and compares every value with the current plan or previous
result. The registry still detaches and validates its handler inputs.
No grant, deadline, signal, argument, result or receipt enters the index.

We also placed the same private marks on A and B in 16 alternating
runs. The median paired time spent checking the task step, names and
values fell in all 96 operation-by-run comparisons. The pooled paired
saving in that interval was 0.46 µs on the no-argument read and
0.75–0.79 µs on the single-argument Effects. The following registry
lookup, detachment and conversion cost 0.13–0.21 µs more. These are
separate medians. The ordinary comparison below measures the net change.

A separate experiment also reused the detached record for zero or one
parameter. It saved one allocation but had a zero median paired change
in five of six comparisons. All six dispatch p95 intervals included
zero. We dropped that change.

### Rechecking the generated tasks

A used the original archive `1b06d82f5af3`, B the updated `012290623a50`.
Only `dist/node/task-host.js` differed in the packages. We installed
each twice in isolated Consumers. Both sides used the same worker
(`e079941c169d` for Effect timing, `d3bf26082fce` for whole tasks).
The comparison used [existing callback clocks](../../benchmarks/effect-exchange/README.md#read-the-tail-of-one-effect)
and no internal dispatch marks. Whole tasks ran without phase clocks.

We rotated AB, BA, AA and BB over 16 sets with 128 warmups and 1,024
pairs per run. Each row has 31,232 mixed pairs on calls 3–63 and as
many same-build controls. Intervals are 95% paired bootstrap estimates
over whole sets (10,000 draws, seed `0x4c455345`). The percentage is
the median of individual paired changes. All time columns use µs.
Differences use the original timings before rounding.

| Dispatch | A p95 | B p95 | B − A [interval] | Same-build Δ p95 | Paired median |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 available | 26.37 | 24.67 | −1.71 [−2.54, −0.38] | −0.25 | −7.9% |
| v1 reserve | 32.58 | 29.17 | −3.42 [−4.96, −1.17] | −0.04 | −10.1% |
| v1 remaining | 25.50 | 23.50 | −2.00 [−3.17, −1.29] | −0.79 | −11.6% |
| v2 available | 20.00 | 19.04 | −0.96 [−1.46, −0.08] | −0.13 | −8.0% |
| v2 reserve | 28.83 | 27.04 | −1.79 [−2.33, −0.96] | −0.12 | −8.5% |
| v2 remaining | 23.17 | 21.25 | −1.92 [−2.75, −1.21] | +0.29 | −10.5% |

Both eight-set batches had lower dispatch p95s for all six rows. The
median paired change before callback entry ranged from −17.4% to −13.5%.
All six p95 intervals after the method returned included zero.

Using A's regular clocks, the increase in dispatch near the **Effect**
p95 ranged from 15.24 to 29.28 µs across the six rows. In the 16 of
96 operation-by-set comparisons inside the earlier 15–23 µs range, the
mean was 18.12 µs. Entry to the application accounted for 10.58 µs
and the return path for 7.54 µs. The stock method itself added 0.60 µs
outside dispatch. This split uses the same calls on each side of the
callback. The marked runs above were separate.

| Full Effect | A p95 | B p95 | B − A [interval] |
| --- | ---: | ---: | ---: |
| v1 available | 141.67 | 137.79 | −3.88 [−7.21, −0.50] |
| v1 reserve | 145.29 | 137.25 | −8.04 [−13.13, −2.29] |
| v1 remaining | 124.08 | 121.83 | −2.25 [−5.83, +2.17] |
| v2 available | 113.83 | 113.83 | +0.00 [−1.58, +2.54] |
| v2 reserve | 133.58 | 134.88 | +1.29 [−3.00, +9.58] |
| v2 remaining | 119.33 | 117.88 | −1.46 [−3.67, +1.25] |

The v2 reservation Effect p95 changed in opposite directions across the
two batches (+1.96 and −0.79 µs). Its p99 rose by 45.33 µs in the pooled
sample, with an interval of [−14.46, +161.00]. For the 94–96% exchange
band, comparing B's mean with A's gave +1.20 µs overall. Dispatch
contributed −0.51 µs, the method +0.12 µs, pipe −0.47 µs, handoff
+0.01 µs, JSON +0.82 µs and other work +1.23 µs. The two builds
ranked different exchanges. This comparison does not establish a
change in codec speed.

| Verified task without phase clocks | A p95 | B p95 | B − A [interval] | Same-build Δ p95 |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 667.00 | 668.08 | +1.08 [−18.79, +24.50] | +11.63 |
| v1 reserve | 732.92 | 731.88 | −1.04 [−15.33, +16.29] | +11.46 |
| v2 read | 556.83 | 546.25 | −10.58 [−27.58, +4.25] | −0.25 |
| v2 reserve | 712.13 | 696.04 | −16.08 [−36.54, −1.46] | +14.50 |

Only the v2 reservation had a steady task p95 interval below zero.
Its same-build interval was wide [−54.88, +46.79]. Including all
64 calls, task p95 changed by +9.50, −18.67, −11.79 and −19.75 µs
respectively. All four intervals included zero. Load varied between
runs. The consistent gain was in dispatch before the callback.

### Result and authority checks

Both installed packages passed 30 [worker lifecycle checks](../../consumer/javascript/tests/worker-reuse.test.mjs)
each. We repeated the 20 interruption cases with the interruption on
start 64 in each package. They covered both versions and both registry
kinds. Cancellation or revocation before commit added no reservation.
After commit, cancellation, revocation and reply loss each added one.
The v2 warmup reservation was counted separately. A new authorized read
saw the expected ledger without repeating the interrupted request.

In the [task-host suite](../../packages/javascript/test/task-host.test.mjs)
only the new enumeration count failed against A. All 21 checks passed
against B. The tests include changed, missing and extra keys, custom
declarations, and cancellation or revocation queued by the synchronous
commit. Neither queued action delivered a result or reached verification.

The SDK (614), independent Node Consumer (855), Tauri frontend (115)
and portable Tauri tests (44) passed. The benchmark group passed
24 Node and four Rust checks. We replayed forward and reverse archives
for exchange, passive invocation and loop timing separately, plus eight
earlier archives. This is local macOS evidence. Other platforms and
remote CI were not run.

## 2026-12-30 — Where stock Effects wait

On an Apple M2 with macOS arm64, Node 24.6.0 and Rust 1.98.0 we measured
the [local sequential reader](#2026-12-30--direct-input-for-sequential-workers)
on `a39eaab` with uncommitted changes. The generated
[inventory tasks](../../fixtures/application-operations/direct-task-outcomes.json)
and the two worker modes stayed fixed. Every call checked the outcome,
Fuel, Effect count and ledger. Reads left stock unchanged. The second
Effect of each reservation read back the ticket from exactly one write.

### Light timing on both sides

A private timing build (`a8196d761178`) marked the send, wait, receive
and complete frame on the worker. The Node marks were the last request
chunk and entry to the reply write. We bracketed the two local clocks
against Darwin uptime at both ends of a run. The table uses eight runs
without Instruments or per-frame CPU counters. Each row covers 1,952
Effects on calls 3–63, ranked by that operation's full round trip.

Times are µs. Only the first numeric column is a p95. Each Δ compares
mean durations on the same 94–96% and 49–51% samples. The last three
columns add to Δ pipe before rounding.

| Mode and operation | Effect p95 | Δ Effect | Δ pipe | Δ request to Node | Δ callback gap | Δ reply to worker |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 available | 62.00 | 29.60 | 16.71 | 6.21 | 0.86 | 9.64 |
| v1 reserve | 66.04 | 33.75 | 17.78 | 7.49 | 1.34 | 8.94 |
| v1 remaining | 56.25 | 25.00 | 16.91 | 7.54 | 0.45 | 8.92 |
| v2 available | 78.67 | 45.07 | 23.65 | 9.04 | 1.06 | 13.54 |
| v2 reserve | 72.83 | 39.02 | 24.10 | 11.87 | 0.71 | 11.52 |
| v2 remaining | 63.46 | 30.00 | 20.03 | 10.02 | 0.37 | 9.64 |

Both delivery directions and the callback gap together accounted for
52.5–67.6% of the increase in Effect time in these light runs.
On the request leg, send setup added 0.12–0.52 µs and the send interval
added 0.48–1.70 µs. On the reply leg, 7.42–10.90 µs of the increase
elapsed between Node entering its write and the worker returning from
`select`. Receiving and assembling the frame added 1.30–2.63 µs. Both
directions include scheduling. A sender and receiver can run at the same
time.

The callback gap excludes the SDK's decode-to-write work. We alternated
the same driver with an arm reading thread CPU and event loop idle at each
boundary. The median gap with light timing was 0.50–0.54 µs, compared
with 2.29–2.50 µs with those counters. Light timing had the smaller median
in all 48 operation-by-run comparisons. This measures probe overhead. The
[portable replay](../../benchmarks/effect-exchange/README.md#separate-callback-work-from-delivery)
uses local elapsed intervals and combines the two delivery directions.
It requires no clock alignment or changes to the host protocol.

We repeated the [benchmark](../../benchmarks/effect-exchange/README.md)
in forward and reverse order with the original phase worker
(`e079941c169d`). Each mode contributed 1,952 steady samples per
operation. With `--invocations`, v1 p95s were 44.67, 57.67 and 58.29 µs
for available, reserve and remaining. The corresponding v2 p95s were
44.29, 48.42 and 47.92 µs. The delivery portion accounted for
93–99% of the extra **pipe** time. Absolute p95s varied between runs.
For example, the exchange-only read p95 reached 145.00 µs on v1 and
152.79 µs on v2. Separate modes do not measure a speedup.

### Which thread was waiting

We used separate macOS System Trace captures for the Node main thread
and the worker. We bracketed identifiable file-position markers on
`/dev/null` to align the trace, then checked the matching I/O calls,
byte counts and contiguous thread states. The widest trace offset
interval was 0.55 µs after rounding up. That interval describes clock
alignment only. State transitions and the cost of tracing add uncertainty.
The two runs cannot be paired or added to the light timings.

We intersected each receive leg with thread states and system calls.
Runnable time and preemption count as scheduler delay. A thread blocked
waiting for input, time running inside wait/read and interruptions have
separate totals. Running time outside those system calls before the
Node read can include work for previous events. From return of the read
to the data callback it includes native and JS dispatch. Neither interval
reveals the length of a JavaScript callback queue.

* **Node receiving requests.** Across 488 ordinary calls per operation,
  the extra 7.93–16.68 µs in this leg near the Effect p95 included
  2.89–5.33 µs of scheduler delay, 1.15–3.60 µs running in `kevent` or
  the matched read, and 2.54–8.45 µs running outside them. Of the last
  interval, 0.19–4.78 µs came after the read. In 2,295 of 2,928 requests
  the trace named a worker waking Node during the send. We found one
  distinct waking worker per lifetime. On those matches the runnable
  interval had a 1.625 µs median and 3.625 µs p95.
* **Worker receiving replies.** We kept 122 ordinary calls per operation.
  For 671 of 732 replies the trace linked the wake to the Node process
  during its write. The corresponding runnable interval had a 5.17 µs
  median and 9.17 µs p95. No peer was assigned from timing alone.
  The smaller sample makes a 94–96% band only two or three observations.
  Ranking by reply time instead, the slowest tenth versus the central
  tenth added 7.70–22.05 µs in five groups, including 3.29–8.23 µs
  runnable or preempted. The v2 read had an exceptional 1.93 ms increase,
  including 1.87 ms of scheduling delay.

The longest two receive legs illustrate different causes. A 10.68 ms
v2 read Effect spent 10.57 ms runnable after Node woke the worker. In
a separate 513 µs request leg the Node thread spent at least 502 µs
running outside the poll after send completion and before reading. It
spent zero time runnable or preempted in that leg. Neither maximum
estimates a typical delay.

A pilot with no confirmed worker PID and one incomplete recording after
a storage error were excluded. We validated the three complete recordings
from that group separately and replaced only the missing read with a
fresh lifetime. That replacement contributed thread states but no
identified peer. These are local observations under varying machine
load, with no measurements for other platforms.

### A different blocking wait

A private macOS build registered one level-triggered `EVFILT_READ`
per worker for blocking waits. The checks for unsolicited input and
EOF still used the original zero-timeout probe. The diagnostic counted
128 waits for 64 reads and 192 for 64 reservations, with no blocking
`select` left. The prototype passed 19 worker reuse tests.

We installed the same 0.5.2 SDK (`1b06d82f5af3`) into independent
Consumers. A used the local `select` reader, B the private `kqueue`
prototype. Ordinary worker hashes started with `d3bf26082fce` and
`6d1d899be563`. Phase builds started with `e079941c169d` and
`941fb9ed2a22`. We rotated AB, BA, AA and BB across 16 sets, using
128 warmups and 1,024 measured pairs per run. Calls 3–63 gave 31,232
mixed pairs and the same number of same-build controls per row. The
95% intervals use 10,000 paired bootstrap draws of whole sets with
seed `0x4c455345`. These longer comparisons saw different machine
load from the clock-alignment runs.

| Steady Effect p95 (µs) | A | B | B − A [interval] | Same-build difference |
| --- | ---: | ---: | ---: | ---: |
| v1 available | 122.38 | 121.25 | −1.13 [−2.63, +4.63] | +1.54 |
| v1 reserve | 128.67 | 126.67 | −2.00 [−5.92, +1.29] | −3.08 |
| v1 remaining | 113.17 | 112.42 | −0.75 [−3.88, +4.96] | −0.50 |
| v2 available | 127.42 | 127.17 | −0.25 [−4.04, +2.71] | −1.83 |
| v2 reserve | 116.17 | 117.79 | +1.62 [−1.29, +2.75] | +1.17 |
| v2 remaining | 103.00 | 104.46 | +1.46 [−1.42, +3.75] | +0.54 |

In A the pipe interval contributed the largest increase in 90 of
96 operation-by-set comparisons against JSON, handler, worker handoff
and other work. Its share of the pooled increase varied from 39.7%
to 43.6% across operations. Handler time included 15.19–22.79 µs of
extra dispatch and 0.31–1.30 µs in the stock methods themselves.
These are elapsed times. Any of these intervals can include preemption.

With ordinary builds, steady verified task p95 changed by −5.71,
−4.42, −1.92 and −3.33 µs for v1 read, v1 reserve, v2 read and v2
reserve respectively. Including launches and retirement, the differences
were +1.08, +7.21, +5.92 and −1.21 µs. All Effect and whole-task p95
intervals included zero. We kept the existing reader. The measurements
do not justify another descriptor and registration per worker.

## 2026-12-30 — Direct input for sequential workers

Local changes on `a39eaab`, Apple M2, macOS arm64, Rust 1.98.0, Node 24.6.0.
We installed the same 0.5.2 SDK (`1b06d82f5af3`) on both sides. The ordinary
0.5.2 worker matched the [registered inventory](0.5.2-macos-arm64.json).
SHA-256 prefixes are `4441b3083665` → `d3bf26082fce` for ordinary builds
and `13344302983a` → `e079941c169d` for [phase timing](../../benchmarks/effect-exchange/README.md).
We checked the candidate's build dependencies against the checkout after
an earlier build picked up a temporary prototype. All comparisons below
exclude that prototype.

For each [stock task](../../fixtures/application-operations/direct-task-outcomes.json)
we checked the declared outcome, Fuel, Effect count and actual ledger after
timing. A read left the ledger unchanged. A reservation passed its ticket to
the second operation and left exactly one reservation. v1 compiled every
invocation. v2 reused the same program within each 64-call lifetime.

### What changed on local streams

A diagnostic build counted replies decoded outside the VM thread across
64 calls of each task and mode. The count fell from 384 to zero. The
[local reader](../../hosts/registered/src/worker/input/local.rs) waits
with the remaining deadline on every refill. The VM still checks for
unsolicited bytes and disconnects before continuing. On output pressure
the input buffer moves once to the background reader so a writer error
can wake the waiting VM.

The first prototype treated a clean idle EOF as an admission error.
The [stream tests](../../hosts/registered/tests/worker_reuse/local.rs)
caught this after a full-size start and reply. They also cover split
records, incomplete input left open until the five-second deadline,
oversized replies, stale receipts and grant changes. A reservation reply
followed by unexpected bytes could not trigger the readback Effect.
The [pressure test](../../hosts/registered/src/worker/output/tests.rs)
kept a buffered record across the switch and delivered the output suffix
once.

On **each** ordinary build the [installed Node consumer](../../consumer/javascript/tests/worker-reuse.test.mjs)
passed 30 cases. A second run moved all 20 interruption cases to the last
call by prepending 62 verified reads. Both registry types and both modes
kept the same effects after cancellation, revocation or lost replies.
Fresh reads agreed with the retained ledger. A late completion neither
published the old receipt nor replayed the write.

### Two matched series on the same Mac

Each series had eight sets. A set rotated AB, BA, AA and BB, alternating
which arm ran first within pairs. A was 0.5.2 and B was the local worker.
We used separate SDK installs, 128 warmups and 1,024 measured pairs per
task and mode in each run. The mixed runs compare workers. The two
same-build runs check for order effects. We drained each probe worker's
timing output through close and checked all 64 reports.

Times below are in µs. Each p95 is a nearest rank for one build.
Intervals give the 2.5th to 97.5th percentiles of the difference in p95
over 10,000 paired bootstrap draws of whole sets (seed `0x4c455345`).
The machine was shared. Median one-minute load samples fell from
13.5 to 4.2 between probe series and from 18.3 to 8.0 between ordinary
series. The intervals describe these observations only. The runs cannot
isolate the effect of system load.


**Effect round trips.** We ranked calls 3–63 by operation, with 31,232
mixed-build pairs and as many controls per row. The first and second
Effects of a reservation remain separate.

| Operation | Series 1 p95 | Series 2 p95 | Pooled p95 | Change | Pooled Δ [95% interval] | Sets lower / 16 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 available | 731.9 → 571.7 | 99.2 → 97.1 | 354.8 → 313.4 | -11.7% | -41.4 [-106.8, -9.1] | 13 |
| v1 reserve | 724.0 → 584.1 | 104.7 → 99.2 | 362.3 → 314.9 | -13.1% | -47.4 [-104.4, -8.6] | 14 |
| v1 remaining | 606.4 → 472.8 | 97.8 → 93.7 | 293.0 → 254.4 | -13.2% | -38.6 [-95.0, -11.3] | 16 |
| v2 available | 513.5 → 433.6 | 107.6 → 103.2 | 273.1 → 243.4 | -10.9% | -29.7 [-65.4, -10.3] | 15 |
| v2 reserve | 501.9 → 430.2 | 104.3 → 99.6 | 273.6 → 243.7 | -10.9% | -29.9 [-57.8, -13.5] | 15 |
| v2 remaining | 417.4 → 354.3 | 93.3 → 88.2 | 227.0 → 200.3 | -11.8% | -26.8 [-51.7, -8.0] | 14 |

The reply delivery p95 fell from 18.08–22.63 to 0.46–0.63. Three local
delivery readings were zero at clock resolution. We kept them and used
absolute differences for that phase. The paired median rose by 0.54–0.79
for other worker work and by 0.29–0.58 for the transport residual.
Overall Effect p99 fell by 20.9–32.5% across the pooled rows.

To locate the remaining delay we [ranked whole exchanges](../../benchmarks/effect-exchange/stats.mjs)
and compared the 94–96% band with the 49–51% band. All components in a
band use the same calls. The mean extra time in reply delivery fell from
17.1–37.5 to 0.22–0.57. On the local build, 51–67% of the extra time
remained in `pipe_ns`, which includes framing, I/O and scheduling on both
sides. This timing cannot separate kernel time from Node event-loop delay.

**Ordinary builds.** A separate [worker reuse run](../../benchmarks/worker-reuse/README.md)
measured complete calls without phase timing. Each row includes 32,768
mixed-build pairs and as many controls, including startup and retirement.

| Task | Series 1 p95 | Series 2 p95 | Pooled p95 | Change | Pooled Δ [95% interval] | Sets lower / 16 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 read | 908.5 → 826.8 | 271.0 → 255.6 | 626.7 → 602.4 | -3.9% | -24.3 [-58.0, -7.2] | 15 |
| v1 reserve | 1414.2 → 1238.9 | 416.8 → 388.7 | 940.7 → 876.7 | -6.8% | -64.0 [-193.2, -12.7] | 16 |
| v2 read | 1302.7 → 1099.4 | 276.5 → 254.8 | 797.2 → 720.8 | -9.6% | -76.4 [-195.6, -25.9] | 14 |
| v2 reserve | 1413.9 → 1255.9 | 362.5 → 348.9 | 888.8 → 829.4 | -6.7% | -59.3 [-155.4, -11.2] | 14 |

The paired median change ranged from −3.01% to −2.28%. The full-call
p99 for v1 reads rose from 3,039 to 3,082 (Δ +43, interval −122 to +261).
Only v2 reads had a pooled full-call p99 interval entirely below zero.
First calls, call 64 and the sum of call 64 and the following first call
all had p95 intervals spanning zero in every task. The sum includes 480
adjacent pairs of calls per task and excludes the gap between calls.
For v2 reservations it rose by 1,390 (interval −3,965 to +3,233).
We cannot conclude that startup or rotation improved.

**Sensitivity to run order.** All pooled same-build p95 intervals included
zero. In the quieter series the mixed-build p95 intervals also included
zero for v1 available, v2 reserve and the full v2 reservation task.
The same-build control shifted by −3.3 for v1 available and +21.0 for the
full v1 reservation. As a separate check we compared both arms of AA to
both arms of BB, grouped by set. All ten pooled p95 point estimates still
fell, but the intervals spanned zero for the three v2 Effects and both
full read tasks. The size of the gain depends on the comparison.
Linux and Windows were not run.

Recheck the transport and collect a forward and reverse trial on one
worker build with the commands below. Recreating the tables requires
both builds and the order controls above.

```sh
cargo test --offline --locked --profile lean --target-dir target \
  --manifest-path hosts/registered/Cargo.toml --test worker_reuse local::
sh scripts/check.sh benchmark-effect-exchange
node benchmarks/effect-exchange/run.mjs --reverse
```

## 2026-12-30 — Worker reply delivery and Node frame timing

Local 0.5.1 worktree on `d55370b`, Apple M2, macOS arm64, Rust 1.98.0, Node 24.6.0.
We compared the [previous](#2026-12-30--stock-effect-handoffs-and-pipe-time)
and current Release workers (`c14cf9ffd546` → `492f6a0bca55`) and SDKs
(`4020ecae861d` → `339daf8e6509`, SHA-256 prefixes). After each timed
[stock task](../../fixtures/application-operations/direct-task-outcomes.json)
we checked outcome, Fuel, Effect count and ledger. Read left no reservations.
Reserve passed its ticket to readback and left exactly one.

The worker owns pending identifiers and borrows three reply strings
during comparison. The portable Node example moves the accepted payload.
The SDK captures scope and request ID before dispatch and builds one reply
directly. Only `dist/node/operation-host.js` changed in the package. Both
builds passed byte checks on four successful and three uncertain replies.

### Verified inventory calls

The ordinary Release runs compared both installed SDKs and workers
together in 16 sets. Each row covers all 64 slots with 32,768 pairs
and the same number of identical-build controls. Times are µs.
Paired changes are medians of the relative change within each pair.
The p50 and p95 columns rank each arm independently. Brackets give
95% intervals from 10,000 whole-set bootstrap draws.
Both build orders ran in every set. Machine load varied.

| Task | p50 | Paired change [interval] | p95 | p95 change [interval] |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 164.33 → 163.33 | −0.29% [−0.52%, −0.04%] | 582.29 → 580.67 | −1.62 [−13.83, +19.50] |
| v1 reserve and read | 214.40 → 214.42 | −0.19% [−0.76%, +0.44%] | 730.25 → 733.96 | +3.71 [−10.92, +53.54] |
| v2 read | 159.31 → 159.08 | −0.43% [−0.61%, −0.24%] | 549.00 → 548.42 | −0.58 [−15.79, +8.33] |
| v2 reserve and read | 191.21 → 189.00 | −0.81% [−1.01%, −0.58%] | 655.67 → 651.67 | −4.00 [−16.88, +22.29] |

The v2 reservation task improved in all 16 sets. Its control moved by
+0.03% [−0.14%, +0.24%]. On v2 read the control itself moved by
−0.17% [−0.32%, −0.04%]. Every task p95 interval included zero.

Holding the SDK fixed, our first worker variant (`6b8a55953d92`)
used borrowed-or-owned strings. Read time rose by 0.20% on each
protocol, with both intervals above zero. We discarded it. For the
selected worker alone, the four paired changes ranged from −0.11%
to 0.00% in 16 sets. All four intervals included zero.

### Effect round trips

The [Effect probe](../../benchmarks/effect-exchange/README.md#read-the-tail-of-one-effect)
used workers `41a148f87720` → `cdd3bf36d0a1` with the matching installed
SDKs. Two series of eight sets gave 31,232 pairs and as many controls
per row on calls 3–63. The paired change covers both series. Times
are µs. The last four columns give **first / second series** increases
on the new build. Compare means at ranks 94–96% and 49–51%, keeping
the same exchanges in each band. JSON and other work make up the rest.

| Effect | Paired change | First p95 | Second p95 | Extra total | Pipe | Inbound | Handler |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 available | −0.58 (−1.56%) | 329.88 → 336.29 | 87.04 → 86.21 | 252.41 / 50.44 | 137.91 / 23.21 | 38.55 / 8.48 | 33.76 / 5.35 |
| v1 reserve | −0.67 (−1.65%) | 403.96 → 380.79 | 100.33 → 98.33 | 289.67 / 61.14 | 170.64 / 27.07 | 40.60 / 6.59 | 34.29 / 10.61 |
| v1 remaining | −0.62 (−1.62%) | 319.08 → 309.92 | 92.50 → 90.79 | 225.83 / 54.88 | 120.49 / 25.24 | 32.26 / 6.51 | 33.28 / 8.51 |
| v2 available | −0.75 (−1.88%) | 311.12 → 287.83 | 90.54 → 89.29 | 198.17 / 53.51 | 105.21 / 25.01 | 31.21 / 5.72 | 23.25 / 8.04 |
| v2 reserve | −0.67 (−1.60%) | 359.79 → 373.38 | 96.96 → 95.96 | 282.16 / 59.58 | 157.95 / 25.86 | 48.82 / 6.65 | 34.26 / 10.24 |
| v2 remaining | −0.54 (−1.40%) | 293.42 → 304.54 | 92.71 → 90.38 | 223.39 / 55.03 | 124.03 / 24.29 | 34.88 / 7.19 | 30.04 / 7.63 |

Paired times fell in at least 13 of 16 sets for each Effect. Control
medians ranged from −125 to +83 ns. Host handling fell by 458–542 ns
(5.9–8.8%), including dispatch and grant checks. Only the pooled v1 readback
p95 interval excluded zero (−7.71 µs [−13.62, −1.21]). Its first
series included zero. The pipe residual accounted for 53–59% of the
gap in the first series and 43–47% in the second. It includes event
delivery, scheduling and I/O. Inbound handoff contributed 14–17%
and 11–17%. We ranked the two series separately because load shifted.

### From the reader thread to the VM

Eight sets used temporary clocks on workers `582aa39ea794` and
`8691f95172d5` with the new SDK on both arms. The paired median for
checking and transferring each decoded reply fell by 84–125 ns. In
the new worker the inbound interval grew by 6.29–6.89 µs between the
same rank bands. Sending through sender return or earlier VM receipt
added 1.28–1.48 µs. Waiting between sender return and receipt added
4.77–5.39 µs. Completion checks added 0.09–0.26 µs. These ranges
span six rows. If the VM received first, the wait counted as zero.
The wait includes queueing and waking the VM thread.

We discarded two incomplete diagnostic runs and collected the final
sender timestamp after the batch. The clocks stayed in scratch builds.
A single-slot condition variable cost an extra 0.25–0.29 µs per
handoff. Removing the outer stdin buffer gave inconsistent readback
tails. We kept the existing channel, buffer and reader lifetime.

### Waiting for the next request

The [Node counters](../../benchmarks/effect-exchange/README.md#where-node-waits-between-frames)
rank each window by its own wall time. Four trials gave 3,904 observations
per task and mode on slots 3–63. Here the window runs from the reservation
reply write to the last chunk of the readback request. Times are µs.
The last four columns compare means at ranks 94–96% and 49–51% for
the same observations in each band.

| Mode | p50 | p95 | Extra wall | Loop idle | Node thread CPU | Residual |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 | 48.54 | 134.83 | 86.47 | 52.00 | 19.91 | 14.56 |
| v2 | 48.21 | 139.75 | 93.14 | 47.04 | 19.84 | 26.26 |

These windows overlap worker time. The residual includes time off
CPU and counter error. Individual residuals can be negative. Between
request arrival and reply write we saw no loop idle time. CPU accounted
for 79–84% of the increase on those six windows. The full timing probe added a median
11.6–12.2% against adjacent plain calls. Invocation timing without these
counters added 2.5–2.9% in separate trials.

### First call after rotation

Read launches in the ordinary comparison took 1.99% longer on v1
and 2.02% longer on v2. The [64-call lifetime](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds)
made one side start first every time. On identical builds going first
cost 12.17% and 12.02%. Matching positions across separate runs still
gave +0.72% [−0.51%, +2.46%] and +1.72% [+0.89%, +2.23%].

Two additional series reversed launch order within adjacent lifetimes
using ABBA and BAAB (A is the earlier build, B the current one).
In 32 sets with 1,024 position-matched pairs per protocol and as
many controls, the paired changes were +0.29% [−0.59%,
+1.37%] on v1 and −0.48% [−2.04%, +0.73%] on v2. Going first still
cost 11.5% on identical builds. The second-position v2 p95 rose by
1.23 ms and 0.87 ms. Only the first series excluded zero. Across both
positions v2 launch p95 moved from 6.77 to 7.30 ms, a change of +0.53 ms
[−0.18, +1.04]. A tail regression remains possible.

With the SDK held fixed, fresh v2 reads changed by −0.17%
[−1.21%, +1.14%]. Median spawn to ready took 2.01 ms on the new worker
versus 2.78 ms for the whole call. A separate v2 rotation check gave
−0.18% [−0.98%, +1.33%]. In all 1,024 pairs including controls, the
first arm received its previous child's close event during startup.
The second arm received it before starting. OS exit can precede
event delivery.

### A completed read can lack a timing record

One old/old trial exited cleanly with an empty diagnostic stream.
We excluded that series and reran both orders with both children
closed and the complete record required after every 64 calls.
In a separate v2 read check, Node paused **after** the verified
64th result. With 0 or 20 ms pauses all 32 children delivered timing
records. At 135 ms the 100 ms cleanup timer ran before stream end.
Eight of eight old and seven of eight new records were empty.
All 48 children exited with code zero and returned all task reports.
This reproduces the symptom. The cause of the original loss is unknown.
The production timer and retirement rules are unchanged.

### Verification

Focused tests caught copied identifiers and payload, missing frame
counters, incorrect field counts and missing replay rows. All passed
after the changes and again after refactoring.

```sh
cargo test --profile lean --locked --offline --target-dir "$PWD/target" --manifest-path hosts/registered/Cargo.toml --lib reply_correlation_borrows
cargo test --profile lean --locked --offline --target-dir "$PWD/target" --manifest-path hosts/tauri/Cargo.toml --no-default-features --example node_host accepted_reply_transfers
node --test --test-reporter=tap --test-name-pattern="final report chunk" benchmarks/effect-exchange/invocation.test.mjs
node --test --test-reporter=tap --test-name-pattern="Node windows" benchmarks/effect-exchange/stats.test.mjs
node --test --test-reporter=tap --test-name-pattern="offline replay prints" benchmarks/effect-exchange/stats.test.mjs
```

Eight combinations of 0.5.0 (`dea5b4e`) and current callers, SDKs and
workers passed 30 cases each. Both local 0.5.1 builds passed 30 normal
and 20 final-slot checks covering revocation, cancellation, late replies
and retained writes. Version, help, both descriptions and all 39 SDK
declarations matched. Rust, Node and C# agreed on six operation and 15
GUI cases. The Rust Consumer passed 1,118 tests, portable Tauri 44 and
the JavaScript groups 1,668. Six older archives replayed. No Windows,
Linux, live desktop or browser, downstream installation, remote CI or release.

## 2026-12-30 — Stock Effect handoffs and pipe time

Local 0.5.1 worktree on `d55370b`, Apple M2, macOS arm64, Node 24.6.0,
Rust 1.98.0. The [previous SDK](#2026-12-30--node-report-decoding-and-verification)
was `bb2c9d7ff0d9`. Repacking the candidate reproduced `4020ecae861d`.
Only `dist/node/transport.js` changed in the tarball. Both packages used
the same generated [stock tasks](../../fixtures/application-operations/direct-task-outcomes.json)
and workers. Package and worker IDs are SHA-256 prefixes.

### Where an individual Effect waited

The [per-operation table](../../benchmarks/effect-exchange/README.md#read-the-tail-of-one-effect)
ranks each round trip independently. The read uses `stock.available`.
The reservation uses `stock.reserve` followed by `stock.remaining`.
The second series coincided with higher system load. We show both
series separately. No artificial background load was introduced.

Each series used 15,616 matched pairs per row on starts 3–63 and as
many same-package controls. Both arms enabled `--bench-exchange`
on worker `41a148f87720`. A denotes the earlier SDK and B the
candidate. Each of eight sets per series ran AB, BA, AA and BB
in varying order, discarding 128 warmup pairs and retaining 1,024
per task and mode per run. Intervals here and below use 10,000
bootstrap resamples of whole sets at 95% confidence.

Times are µs. The two p95 columns compare old → new. The remaining
columns show the candidate's **first / second series** mean increase
from ranks 49–51% to 94–96% on the same exchanges in each band.
JSON and other checks account for the remaining time.

| Effect | Earlier p95 | Busier p95 | Extra total | Pipe | Handoff | Host handling |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 available | 70.38 → 70.71 | 217.46 → 218.67 | 36.47 / 135.62 | 16.76 / 54.70 | 6.77 / 12.44 | 4.27 / 30.80 |
| v1 reserve | 72.17 → 73.42 | 244.21 → 249.00 | 37.96 / 168.44 | 17.19 / 72.91 | 5.37 / 11.57 | 6.21 / 44.63 |
| v1 remaining | 68.54 → 67.21 | 216.63 → 206.29 | 33.02 / 133.24 | 16.71 / 53.10 | 5.59 / 10.35 | 3.85 / 33.94 |
| v2 available | 68.25 → 69.25 | 232.04 → 220.21 | 35.33 / 145.02 | 17.08 / 63.28 | 5.94 / 12.05 | 3.59 / 29.45 |
| v2 reserve | 75.08 → 74.63 | 276.63 → 267.75 | 40.18 / 185.46 | 20.55 / 86.34 | 5.86 / 20.03 | 4.95 / 38.64 |
| v2 remaining | 71.13 → 69.63 | 232.79 → 241.33 | 35.83 / 163.15 | 17.65 / 73.74 | 6.02 / 20.69 | 4.04 / 32.42 |

The transport residual accounted for 45.3–51.1% of this gap in the
first series and 39.9–46.6% in the second. Handoffs accounted for
14.2–18.6% and 6.9–12.7%. The outbound part of the increase stayed
below 0.19 µs. The remainder was almost entirely inbound. Transport
was the largest contributor in 87 of 96 set, mode and operation
combinations. Host handling accounted for 10.2–16.4% in the first
series and 19.9–26.5% in the second.

Node now consumes a full incoming chunk without creating a redundant
view and writes the serialized reply directly as UTF-8 text. Across
both series the median paired change in reply encoding was −0.71 µs.
UTF-8 conversion now happens in the stream write, so the pipe clock
rose by 0.42–0.46 µs. Combining encoding, Node overhead including
the size check, and pipe time gave a paired saving of 0.21–0.33 µs.
The whole round trip fell by a median 0.21–0.38 µs per pair
(0.59–0.99% across the six rows).
Same-package controls also moved by −0.17 to −0.04 µs. Only v1
`stock.remaining` had a pooled p95 change whose interval excluded
zero (−5.29 µs [−16.42, −0.38]). Its first series included zero.

Two additional series of eight trials each used temporary clocks on
a separate worker build (`4a71f88ddef5`) and Node driver. The earlier
series used the old SDK and the busier one the candidate. All 49,152
measured requests per series used direct local writes. On calls 3–63,
the gap from reader notification to VM receipt grew by 5.64–8.06 µs
in the earlier series and 8.69–14.93 µs in the busier one. The interval
after receipt through write completion checks changed by less than
0.30 µs in either series.

The two clocks have unrelated origins. Within each 64-call worker,
subtract each direction's minimum separately. The two minima together
remain an unassigned part of the round trip. In the earlier series,
extra time up to Node's last request chunk was 11.49–13.49 µs and
extra time from Node's reply write to the reader getting data was
8.57–11.45 µs. In the busier series these ranges were 28.14–57.33
and 15.65–23.26 µs. Directional ordering varied by trial. These
figures include I/O, event-loop delay, scheduling and probe overhead.
They give no absolute one-way times or isolated OS costs. The series
ran at different times and cannot establish an SDK speedup.

### Verified stock tasks without phase clocks

The [installed SDK comparison](../../benchmarks/worker-reuse/README.md#compare-two-installed-sdk-builds)
used Release worker `c14cf9ffd546`, with all 64 starts including launch
and retirement. Each row contains 32,768 pairs and as many same-build
controls across 16 sets. The paired column takes the median of the
relative change within each pair. The percentile columns summarize
each arm independently.

| Task | p50 (µs) | Paired change [interval] | p95 (µs) | p95 change (µs) [interval] |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 148.67 → 148.58 | +0.15% [−0.05%, +0.43%] | 532.96 → 551.71 | +18.75 [−0.29, +26.50] |
| v1 reserve and read | 204.75 → 203.42 | −0.59% [−0.89%, −0.35%] | 680.88 → 685.67 | +4.79 [−9.17, +31.58] |
| v2 read | 143.75 → 143.21 | −0.30% [−0.45%, −0.04%] | 534.58 → 537.63 | +3.04 [−12.46, +22.25] |
| v2 reserve and read | 181.13 → 181.54 | −0.29% [−0.66%, +0.14%] | 602.63 → 595.33 | −7.29 [−60.17, +4.58] |

The v1 read paired change went from −0.07% to +0.40% across the two
uninstrumented series. The first v1 reservation on a fresh worker
took 2.44% longer across both series [+0.96%, +4.57%]. All four
full-task p95 intervals included zero. Even the same-package v1
reservation control shifted by −23.21 µs [−47.71, −1.83].

As a cross-check, another 16 sets used one installed package per
fresh Node process (64 processes, ABBA, BAAB, BBAA and AABB).
The v1 read change was −2.12% [−8.46%, +4.14%] and its same-package
control was +6.82%. The first v1 reservation changed by −4.50%
[−10.44%, +1.30%]. In a separate analysis of 512 matched first
calls with exchange clocks enabled, this reservation's full duration
changed by +0.45% [−1.98%, +1.76%] and its two Effects together by
−0.74% [−2.02%, +1.84%]. Neither the launch slowdown nor an overall
p95 improvement reproduced consistently.

### Transport and lifecycle checks

On the previous installed package, the short exchange created two
redundant views and passed a buffer to stdin. The candidate reused
whole chunks and wrote the exact serialized line as UTF-8. Both
packages accepted 65,536 bytes including the line feed and refused
65,537 bytes with the same error. The test included escaped and
multibyte text. Fragmented and coalesced frames retain their own
bounds and validation.

Each stock run checked the result, Fuel, Effect count and final
ledger after timing. Reads left no reservation. Reserve and readback
left exactly one. The paired driver checked actual compilation status,
stdin retirement on call 64 and eventual child close separately.
Both replay orientations passed. Duplicate or mixed-build archives
were rejected. The worker source, public declarations, version and
protocol stayed unchanged in this comparison.

The SDK and Node Consumer suites passed 609 and 855 tests. Both
installed SDKs passed 30 reuse tests each plus 20 interruption cases
each moved to the last start. All eight local combinations of the
0.5.0 and current caller, SDK and worker passed 30 checks apiece.
Rust, Node and C# agreed on six operation and 15 GUI cases. These
were local fixtures on macOS. No Linux, Windows, browser, installed
downstream application or remote CI run is included.

## 2026-12-30 — Node report decoding and verification

Local 0.5.1 worktree on `d55370b`, Apple M2, macOS arm64, Node 24.6.0,
Rust 1.98.0. Repacking the [preceding SDK](#2026-12-30--per-call-stock-costs-and-worker-handoffs)
reproduced `8f3224bf6207`. Only `dist/node/worker-protocol.js` and
`dist/agent/data.js` differ in `bb2c9d7ff0d9` (SHA-256 prefixes).
Both installed packages ran the same generated [inventory tasks](../../fixtures/application-operations/direct-task-outcomes.json)
on Release worker `c14cf9ffd546`. Here v1 and v2 mean sequential
worker modes. After each timed call the harness checked the result,
Effect count, Fuel and ledger. Reads left no reservation. Reserve
followed by read left exactly one.

### Where report time went

The [report table](../../benchmarks/effect-exchange/README.md#node-report-costs)
groups the existing clocks within each invocation. A separate paired run
with those clocks enabled on both SDKs compared 15,616 pairs per row
on starts 3–63, plus as many identical-build controls. Times are p50 in
µs. Setup ends at the second observation, before application verification.
The combined column counts just the two decodes and setup.

| Task | Strict decoding | Verification setup | Combined | Entire report |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 5.25 → 4.96 | 3.08 → 2.79 | 8.42 → 7.83 | 15.13 → 14.42 |
| v1 reserve and read | 5.71 → 5.46 | 3.54 → 3.21 | 9.42 → 8.83 | 16.79 → 16.29 |
| v2 read | 5.75 → 5.46 | 3.25 → 2.96 | 9.13 → 8.50 | 16.29 → 15.63 |
| v2 reserve and read | 6.12 → 5.83 | 3.54 → 3.25 | 9.83 → 9.29 | 17.29 → 16.79 |

Outer decoding fell by 0.21–0.25 µs and inner parsing by 0.04–0.08 µs.
The combined median fell by 0.54–0.62 µs (5.5–6.9%). All eight matched
sets per row favored the candidate. The median of individual paired
differences was −0.50 µs. Identical-build medians differed by at most
42 ns on that interval. Envelope and typed result checks rose by 1–42 ns.
Effect requests use the same parser outside the report interval. Their
total decode time per invocation fell by 124–166 ns. Component medians
do not add.

Setup p95 fell by 0.33–0.38 µs across the four rows. Strict decoding
p95 fell by 1.13 and 0.92 µs for v1 and v2 reads. For reservations,
the 95% intervals for that change included zero. All four intervals for
the p95 change of the entire report included zero.

The decoder scans with a local cursor. It searches for a string
boundary only if the short scan missed it. Unescaping and checking the
resulting Unicode text remain mandatory. When three bytes per UTF-16
unit fit the budget, the session can validate the string with
`String.prototype.isWellFormed`. Otherwise the exact counter can skip
a proven ASCII prefix while charging every byte.

A separate run on temporary instrumented copies used worker `41a148f87720`
and 7,808 ordinary calls per SDK per row. Scanning the escaped string
fell from 0.63–0.67 to 0.46–0.50 µs. Checking the original report text
fell from 0.33–0.38 to 0.13 µs. Combining caller cancellation with
host closure took 2.04–2.08 µs in the candidate. Both signals stay
active through verification. These timings include extra clock overhead.

Sixteen fresh Node processes each replayed 122 real reports per row
in memory. After four warmup batches, eight batches of 2,048 replays
measured both parses, two shape checks and raw text validation. The
median paired thread CPU reduction was 0.39–0.43 µs per report. All
16 processes favored the change in each row. Two copies of the old
SDK differed by at most 0.021 µs in paired medians. This excludes the
worker, IPC, authorization and the application verifier.

### End-to-end inventory calls

With phase clocks **off**, two series each rotated eight complete sets
of [installed SDK comparisons](../../benchmarks/worker-reuse/README.md#compare-two-installed-sdk-builds).
Both orders of the old and new packages and two identical-package
controls ran 128 warmups and 1,024 pairs each. This gives 32,768
comparison pairs and 32,768 control pairs per row, including starts 1,
2 and 64. Durations are in µs. The percentage is the median of the
relative changes **within pairs**. Intervals use 10,000 draws of whole
matched sets with replacement (95%).

| Task | p50 | Paired change [interval] | p95 | p95 difference [interval] |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 136.04 → 135.67 | −0.28% [−0.42, −0.11] | 448.13 → 446.42 | −1.71 [−7.29, +5.67] |
| v1 reserve and read | 187.17 → 186.63 | −0.36% [−0.56, −0.10] | 586.50 → 587.21 | +0.71 [−13.75, +15.46] |
| v2 read | 137.50 → 136.67 | −0.61% [−0.81, −0.41] | 417.67 → 422.21 | +4.54 [−8.79, +7.83] |
| v2 reserve and read | 172.90 → 172.50 | −0.52% [−0.82, −0.18] | 573.29 → 570.54 | −2.75 [−17.75, +19.75] |

The candidate won 13–15 of 16 sets in each row. Paired changes on
ordinary calls alone ranged from −0.61% to −0.32%. Same-build controls
ranged from −0.05% to +0.20% overall. The intervals for these controls,
launches and differences between the two p50s or p95s all included
zero. The v2 read p95 also rose 4.00 µs in the control.

As a cross-check, 64 matched sets ran one SDK per fresh Node process
(256 processes, 131,072 pairs per row). A denotes the old package
and B the candidate. Each set used ABBA, BAAB, BBAA or AABB, rotating
task and package order. Paired changes in table order were
−1.67%, −0.33%, −1.78% and −0.77%. Only v2 read excluded zero for
both the paired change and p95 difference (−45.25 µs). Its p95 moved
the other way with both SDKs in one process.

The first 16 sets raised the v2 reserve p95 on calls 3–63 by 39.83 µs.
Three further series of 16 sets gave −98.58, +0.46 and −50.75 µs.
The pooled difference was −38.17 µs [−78.58, +12.71]. Even identical
packages differed by −44.88 µs [−88.75, −8.71] in the same comparison.
These runs do not establish a consistent tail improvement or regression.

We also ranked 1,952 ordinary calls per row by total time in the two
live `--invocations` runs of the candidate. Comparing mean times for
ranks 94–96% and 49–51%, decoding plus setup accounted for 3.6–9.6%
of the gap. Worker handoffs and pipe residuals accounted for 42.9–50.1%.
These include I/O, queueing and event-loop delay. The clocks cannot
isolate OS scheduling.

### Multilingual text and limits

An initial regex optimization made the isolated text check slower on
4 KiB Chinese and emoji strings. We discarded it. The existing
[GUI frame benchmark](../../benchmarks/node-worker-decoding.md) compared
the selected decoder in both orders. All 64 pairs favored it on the
594-byte escaped report. The two runs gave 4.49 → 3.21 and
4.44 → 3.19 µs per frame, ordered by SDK. There were 32 pairs per
order, 4,096 frames per batch after 2,048 warmups. The ordinary GUI
request showed no consistent win.

Separate checks used eight fresh Node processes and synthetic JSON
strings, including quotes and ASCII padding. At 4 KiB the combined
outer decode and raw text check used about 21% less thread CPU for
Chinese and 33% less for emoji. At the 128 KiB raw report limit the
same comparison saved 11% and 24%. **Raw text alone regressed** by
50% and 33% at that limit in this mixed-size run. Two-byte text at
128 KiB was essentially flat in the combined measurement (+0.5%).
These ratios use the median paired CPU difference divided by the
baseline median. They exclude the inner parse, dispatch and application
verification. The inventory timings above use much smaller reports.

### Coverage and reproduction

Both installed SDKs agreed on 20,917 accepted cases and 43,505 refusals,
including exact values or error names and messages. The same corpus
passed in a second Node process without `String.prototype.isWellFormed`.
This simulates a missing intrinsic. It does not test an older browser.
The checks cover worker versions 1–4, both profile settings, duplicate
keys after unescaping, UTF-8, numeric spelling, node and depth budgets,
bounded agent messages and raw reports. Both paths also checked byte
counts for all Unicode scalars in 2,172 blocks and individually rejected
all 2,048 isolated surrogate units.

Run the focused checks from the repository root.

```sh
npm run build --prefix packages/javascript
node --test --test-reporter=tap --test-name-pattern='raw reports|UTF-8 checks' packages/javascript/test/agent-data.test.mjs
node --test --test-reporter=tap --test-name-pattern='decoded multilingual reports|a report escape|escaped reports|plain and escaped|short token scans|worker strings' packages/javascript/test/worker-protocol.test.mjs
node --test --test-reporter=tap --test-name-pattern='steady report costs' benchmarks/effect-exchange/stats.test.mjs
node --test --test-reporter=tap --test-name-pattern='offline replay prints' benchmarks/effect-exchange/stats.test.mjs
node --import 'data:text/javascript,delete%20String.prototype.isWellFormed' --test --test-reporter=tap --test-name-pattern='raw reports|decoded multilingual reports|short worker text|worker strings' packages/javascript/test/agent-data.test.mjs packages/javascript/test/worker-protocol.test.mjs
```

The text tests first counted 50 character reads on short reports. Further
checks caught two Unicode regex scans, 256 reads on an exact-fit ASCII
report, a rescanned prefix and a sliced suffix. Worker tests caught an
extra boundary search and a Unicode regex scan. The benchmark runs first
reported a missing `reportTail` and then missing combined decode output.
The first four focused commands passed 6/6, 6/6, 1/1 and 1/1.

Without the intrinsic, two native-only cost assertions failed (7/9).
The value checks still run on both paths. All nine passed with and
without the method after scoping those two assertions.

The `javascript` and `node-consumer` groups passed, including 606 SDK
and 855 Node Consumer cases. Cancellation when verification starts
preserves the report. Cancellation or host closure during readback
keeps the application verifier from running. Revoking permission can
withhold a result after its write. Both installed SDKs passed 30 stock
checks plus 20 interruptions moved to start 64. All eight combinations
of 0.5.0 (`dea5b4e`) and local caller, SDK and worker passed 30/30.

The `operation-evidence`, `registered-gui`, `portable-tasks` and
`benchmark-effect-exchange` groups passed, including six operation
and 15 GUI cases across Rust, Node and C#. Both live benchmark orders
and earlier archives replayed successfully. Repeated samples and mixed drivers
were rejected. Repacking reproduced the candidate byte for byte.
No real browser, downstream installation, CI, Windows or Linux run
is included in this record.

## 2026-12-30 — Per-call stock costs and worker handoffs

Local 0.5.1 worktree on `d55370b`, Apple M2, macOS arm64, Node 24.6.0,
Rust 1.98.0. Starting from the [call 64 comparison](#2026-12-30--worker-retirement-on-call-64),
repacking reproduced SDK `af8f2731a1f8`. Only `dist/agent/data.js` changed
in the candidate `8f3224bf6207` (SHA-256 prefixes). Both ran the generated
[inventory tasks](../../fixtures/application-operations/direct-task-outcomes.json).
After each timed call the harness checked the exact outcome, Fuel, Effect
count and ledger. A read left zero reservations and a reservation followed by a read
left exactly one.

### What each call pays for

With the [invocation clocks](../../benchmarks/effect-exchange/README.md#per-call-host-costs)
and worker `41a148f87720`, eight trials per SDK and clock setting rotated
through four positions and both initial orders. Each cell below covers
7,808 calls on starts 3–63. The table gives candidate medians in µs.
The last column sums both capture intervals **per call** before taking the
median. Capture includes the open or task checks adjacent to each snapshot.

| Task | Node outside wire | Plan | Start after capture | Report | Stock verifier | Delivery | Capture before → after change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 read | 30.25 | 2.71 | 5.92 | 14.58 | 1.04 | 1.50 | 5.29 → 3.25 |
| v1 reserve and read | 33.17 | 3.21 | 7.04 | 15.83 | 1.04 | 1.67 | 6.21 → 3.67 |
| v2 read | 30.96 | 2.71 | 5.88 | 15.04 | 1.08 | 1.54 | 5.38 → 3.25 |
| v2 reserve and read | 33.38 | 3.17 | 6.92 | 16.33 | 1.04 | 1.67 | 6.21 → 3.62 |

For the same calls the time inside the wire divided as follows (µs).
The two rightmost columns include scheduling and transport. They are
kept separate from the intervals doing work in the worker and host.

| Task | Start decode | Worker local work | Effect work | Worker handoffs | Pipe residuals |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | 3.62 | 15.58 | 18.17 | 4.83 | 29.46 |
| v1 reserve and read | 3.92 | 26.42 | 34.83 | 7.38 | 42.17 |
| v2 read | 3.62 | 11.12 | 18.62 | 4.88 | 29.71 |
| v2 reserve and read | 3.92 | 16.33 | 35.48 | 7.33 | 42.13 |

Each synchronous stock observation itself took 0.17–0.25 µs. Component
medians need not add to the median total. The new clocks added 0.29–1.39 µs
to the median Node interval across matched trials. With these extra clocks
off, the median change in the Node interval was −1.77 to −2.63 µs.

The SDK now freezes the record already detached by `fields()` after copying
its children. For records without arrays it can prove the JSON byte budget
from the validated text and node counts. Arrays and uncertain sizes retain
the exact serialization check. The two snapshots stay independent.

An isolated comparison used 12 fresh Node processes, each rotating four
installed copies through batches of 4,096 snapshot pairs. The read pair
took 2.99 µs originally, 2.19 µs with only the copy change and 1.48 µs
with both changes. For reservations the same figures were 3.10, 2.33
and 1.55 µs. These are medians of per-process batch medians. The paired
thread CPU savings were 1.51 and 1.57 µs. Two copies of the original SDK
differed by less than 0.02 µs in median paired elapsed time.

We also counted one empty buffer and two or three full-chunk views per
ordinary call in 122 calls per task and mode. An isolated loop estimated
0.13–0.17 µs for those allocations. We left the framing path unchanged.
This loop cannot predict end-to-end savings or represent split frames.

### End-to-end comparison without phase clocks

The ordinary Release worker `c14cf9ffd546` ran both offline-installed
packages in both orders with identical-package controls. Each row covers
16,384 matched calls, including launches, after 128 warmups per 1,024 pairs.
Intervals resample eight complete matched sets 10,000 times. Percentage
changes use the median per-pair change. Times are in µs.

| Task | p50 before → after | Paired change | p95 before → after | p95 change with 95% interval |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 112.83 → 110.42 | −2.10% | 256.50 → 262.67 | +6.17 [−13.67, +15.29] |
| v1 reserve and read | 152.17 → 149.75 | −1.57% | 240.04 → 236.71 | −3.33 [−13.54, +0.63] |
| v2 read | 110.67 → 108.08 | −2.23% | 256.75 → 238.33 | −18.42 [−27.71, −5.00] |
| v2 reserve and read | 144.67 → 142.21 | −1.75% | 238.54 → 230.75 | −7.79 [−17.63, +3.58] |

All four paired medians improved in all eight sets. On calls 3–63 alone,
the medians improved by 1.58–2.24%. The v2 read p95 difference between
two identical-build positions reached +18.33 µs. In a separate series
with one SDK per Node process, 16 balanced groups of four processes gave
32,768 pairs per task and mode. Paired medians improved by 2.58–4.01%.
The v1 and v2 read p95 differences changed sign to −14.13 and +3.08 µs.
All four p95 intervals included zero in this series. The magnitude of the
median change depends on the setup, and there is no consistent p95 win.

### How much of the tail was waiting

Eight matched trials with the phase clocks compared a single active Node
host with two independent hosts running the same tasks concurrently.
Both hosts started after a ready barrier. Archiving waited until both
timed series ended. Their timed windows overlapped by at least 98.8%.

On calls 3–63 the primary host's p95 rose in seven of eight trials per
task and mode. We retained the exceptional solo series. It took 5.60 s
against 1.65–1.78 s for the other solo series. The slowdown also affected
the arm without phase clocks. For example, v1 read p50 on that arm went
from a typical 99.6 µs to 321.2 µs. The cause of this spike is unknown.
Pooling all calls would put solo p95 above concurrent p95 in all four
cells, reversing the result in most individual trials.

The following table uses **only the concurrent primary host**. Rank the
same 7,808 ordinary calls per cell by total elapsed time. Subtract the
mean of the 49–51% band from that of the 94–96% band in every column (µs).

| Task | Total increase | Worker handoffs | Pipe residuals | All remaining elapsed time |
| --- | ---: | ---: | ---: | ---: |
| v1 read | 153.88 | 12.44 | 44.09 | 97.35 |
| v1 reserve and read | 238.88 | 20.54 | 65.56 | 152.78 |
| v2 read | 148.03 | 13.63 | 44.71 | 89.69 |
| v2 reserve and read | 236.06 | 17.51 | 61.55 | 157.00 |

Handoffs and pipe residuals accounted for 33.5–39.4% of the increase.
They include I/O, buffering, queueing, wakeups and event delivery.
Preemption can also occur within any measured work interval.

A separate check used the ordinary worker and bracketed the direct
invocation with Node main-thread CPU and event loop idle counters.
Sixteen balanced solo/concurrent trials gave 15,616 ordinary calls per
cell per condition. Concurrent p95 rose in 15–16 trials per cell.
Within the concurrent calls the same ranked-band calculation attributed
63.0–66.7% of the increase to Node thread CPU time and 45.1–72.4 µs
to event loop idle time. The signed remainder was 12.8–26.0 µs including
blocking, preemption and measurement error. An empty bracket gave a
median remainder of −1 µs. Negative samples were retained. These counters
overlap the worker breakdown above. Neither method isolates pure scheduler time.

### Do the savings survive concurrent calls?

Two fresh Node processes ran the same stock task concurrently, each
with its own ordinary worker. Each of eight sets swapped the SDKs between
process positions and included both same-package controls. Both processes
waited at each task boundary. We averaged the two candidate-minus-baseline
differences per set, then took the median across sets. Each series covers
15,616 ordinary calls per SDK per cell in the cross-package comparisons.

| Task | Thread CPU p50 change with counters | Elapsed p50 change without counters | Elapsed p95 change without counters | Median absolute same-package p95 difference |
| --- | ---: | ---: | ---: | ---: |
| v1 read | −3.25 | −3.26 | +2.07 | 15.03 |
| v1 reserve and read | −4.75 | −1.17 | −16.15 | 16.05 |
| v2 read | −4.75 | −1.97 | −11.69 | 16.03 |
| v2 reserve and read | −4.88 | −5.54 | −2.52 | 20.09 |

All changes are in µs. Thread CPU p50 fell in six to eight sets per cell.
The controls apply the same calculation to opposite positions in the two
same-package runs. With counters, v2 reservation p95 moved by +14.05 µs,
with opposite signs in the two process orders. Without counters it
fell in four of eight sets. Under contention the median and especially
the tail remain sensitive to the order and measurement method.

### Separate worker diagnostic

An isolated copy of the benchmark worker (`89a0890a0f0f`) added six local
timestamps between start admission and queueing the report. It checked
that all seven intervals summed to local elapsed time and subtracted the
nested exchanges once from the VM interval. In eight trials, median input
validation, compilation or reuse and session preparation together took
4.33 / 10.00 µs on v1 reads / reservations and 0.83 / 1.46 µs on v2.
Constructing and encoding the inner report took 1.04–1.08 µs per call.
These are diagnostic timings on calls 3–63. The extra timestamps were
confined to the local copy. The reference worker and protocol stayed unchanged.

### Reproduction and regression checks

From the repository root, run these checks sequentially. For the uninstrumented
comparison, use the [installed SDK commands](../../benchmarks/worker-reuse/README.md#compare-two-installed-sdk-builds)
in both orders, once with each package against itself, then repeat with
`--sequential-v2`.

```sh
npm run build --prefix packages/javascript
node --test --test-reporter=tap --test-name-pattern='stock observation|observation records|UTF-8 checks' packages/javascript/test/agent-data.test.mjs
sh scripts/check.sh benchmark-effect-exchange
node --test --test-reporter=tap --test-name-pattern='host clocks|per-call bands|offline replay prints' benchmarks/effect-exchange/invocation.test.mjs benchmarks/effect-exchange/stats.test.mjs
node benchmarks/effect-exchange/run.mjs --invocations
node benchmarks/effect-exchange/run.mjs --invocations --reverse
```

The two stock observations initially created four records instead of two,
then still serialized twice for the byte limit. The focused checks now see
two owned records and zero serializations. Both SDKs agreed on 2,318
input and quota combinations (1,538 accepted and 780 rejected). The three
benchmark tests first detected missing host clocks, an extra sample field
(`11 !== 10`) and a missing ordinary-call table. All three now pass.
Both new archives replayed, as did the six older exchange and report trials.

Local checks passed for the JS SDK (595), Tauri frontend (115), Node
Consumer (855), operation evidence, registered GUI and portable tasks.
Each installed SDK passed [30 sequential checks](../../consumer/javascript/tests/worker-reuse.test.mjs)
and 20 more with interruptions moved to start 64 in a temporary copy.
These check the outcome and retained ledger across revocation, cancellation
and lost replies. All eight combinations of the archived 0.5.0 caller,
SDK and worker with their current counterparts passed 30/30 each.
This covers local macOS stock fixtures. Linux, Windows and downstream
applications were outside this comparison.

## 2026-12-30 — Worker retirement on call 64

Local 0.5.1 worktree on `d55370b`, Apple M2, macOS arm64, Node 24.6.0,
Rust 1.98.0. The two offline SDK tarballs (`d804513cad8b` and
`af8f2731a1f8`, SHA-256 prefixes) differed only in
`dist/node/worker-process.js`. Both used the same Release worker
(`c14cf9ffd546`) for end-to-end comparisons and the same opt-in clock
build (`41a148f87720`) for the [phase breakdown](../../benchmarks/effect-exchange/README.md#worker-retirement-on-call-64).

### Where retirement time went

Replaying the [previous eight trials](#first-reuse-and-retirement)
reproduced the **12.75–12.98 µs** median extra time in `park_ns`
on call 64 versus call 62. The new clocks measure the last call only.
They time Node's synchronous `stdin.end()`, including initiating EOF.
Waiting for exit and starting the replacement on call 65 are outside it.

Eight trials per SDK and clock setting rotated through all four test
positions. Each combination contributed 128 retirements per task and
mode. The table gives baseline medians in µs. The last column is the
median of each call's share of `park_ns`.

| Task | Before end | `stdin.end()` | After end | Whole park | End share |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 read | 2.79 | 9.88 | 1.79 | 14.98 | 67.5% |
| v1 reserve and read | 2.04 | 9.52 | 1.00 | 13.00 | 73.2% |
| v2 read | 2.42 | 9.85 | 1.65 | 14.33 | 67.5% |
| v2 reserve and read | 2.06 | 9.27 | 1.04 | 12.81 | 72.4% |

The per-call parts sum exactly. Their medians need not. Across all 512
retirements per SDK, the median share was 69.6% before and 70.8% after.
The extra clocks themselves increased measured `park_ns` by 1.38 and
1.87 µs in matched trials. These shares describe the instrumented path.
With only the original park clock, the median change in the 64−62
difference was −0.001 µs [−0.354, +0.334]. We excluded an earlier
control run that enabled the extra clocks on both arms. The replacement
checked each mode against the actual number of rows with timing detail.

### What changed

A timer count on each inventory task initially found 63 idle callbacks
and one timer cleared twice per full lifetime. Each child now reuses one
idle callback and clears each of its 63 independent one-second deadlines
once. It still retires on call 64, clears challenges, sends EOF before
returning and arms a separate 100 ms cleanup guard.

Against the ordinary worker, two order-balanced comparisons put the median
saving **before** `end()` at 0.30 µs with interleaved workers and 0.29 µs
with separate lifetimes. Each used 512 matched pairs with the end clock.
With only the outer park clock the paired change was +0.03 µs
[−0.30, +0.19]. We found no reliable reduction in total parking time.

### End-to-end checks with clocks off

Across 20 pairs of opposite-order trials per mode, each row covers
40,960 matched invocations, including launches. The last column gives
the candidate minus baseline p95 and a 95% interval from 10,000 bootstrap
draws of whole trial pairs.

| Inventory task | Paired median change | Before p95 (µs) | After p95 (µs) | Change (µs) |
| --- | ---: | ---: | ---: | ---: |
| v1 read | −0.05% | 303.79 | 305.33 | +1.54 [−7.96, +10.92] |
| v1 reserve and read | −0.16% | 362.88 | 362.71 | −0.17 [−9.33, +9.08] |
| v2 read | +0.14% | 316.92 | 317.21 | +0.29 [−6.25, +5.79] |
| v2 reserve and read | +0.04% | 371.63 | 376.79 | +5.17 [−1.37, +19.04] |

Interleaving two retiring workers put call 64 at +3.41 µs overall,
including a v2 read slowdown of +8.44 µs [+3.27, +17.88]. On v2 reads,
calls 64 and 65 together moved by +35.72 µs [+3.44, +88.98]. Equivalent
positions on call 64 in same-package controls also differed (+4.16 µs overall).

We repeated 1,024 groups of four independent 64+1 bursts, balancing
order and waiting for both children of each burst to exit before the next.
Call 64 moved by −0.48 µs [−3.66, +1.67] overall and +0.56 µs
[−6.36, +4.65] on v2 reads. The sum of calls 64 and 65 moved by
−15.77 µs [−52.35, +9.24] overall and +1.42 µs [−59.10, +46.03]
on v2 reads.

We also kept one inventory host active for 1,024 calls after 128 warmups,
running complete series in four balanced orders. Call 64 moved by
+5.02 µs in the first 16 trials and +0.13 µs on repetition. Pooled,
its change relative to call 62 was +3.96 µs [+1.33, +6.40].
With each SDK in a separate Node process (64 processes, 4,096 measured
retirements), the same comparison gave +0.13 µs [−3.48, +3.23].
Call 64 itself moved by +0.66 µs [−4.57, +6.58], and all four p95
difference intervals included zero. We retained the allocation reduction.
End-to-end latency remains sensitive to the measurement setup.

### Lifecycle and permissions

Both installed packages passed 30/30 [sequential tests](../../consumer/javascript/tests/worker-reuse.test.mjs)
apiece. We withheld the first child's close notification until the
replacement was handling a read. The write on call 64 left one reservation.
The new read returned its own result with no old receipt, and a write
without a fresh grant was denied. In a separate local copy, 62 leading
reads moved the existing interruption cases to call 64. All 20 passed
per package across both modes and registry styles, including cancellation
and revocation before and after commit and a lost reply. Each case checked
the retained ledger and a fresh read.

The unchanged 0.5.0 caller at `dea5b4e` and the current tests also
passed 30/30 each with all four pairings of [0.5.0](0.5.0-macos-arm64.json)
and current SDKs and workers. In a local copy of the Node peer fixture,
a peer waiting for EOF exited normally. A peer delaying exit past the
cleanup deadline was stopped without affecting its replacement. This run
did not cover Windows, Linux or installed downstream applications.

The focused tests first reported missing rotation timing and an extra
field rejected by the earlier verifier. Both now pass. Replay old and new
clock formats separately.

```sh
sh scripts/check.sh benchmark-effect-exchange
node --test --test-reporter=tap --test-name-pattern='only call 64|rotation clocks' benchmarks/effect-exchange/invocation.test.mjs benchmarks/effect-exchange/stats.test.mjs
node --test --test-reporter=tap --test-name-pattern='one idle callback' packages/javascript/test/worker-reuse.test.mjs
node benchmarks/effect-exchange/run.mjs --invocations
node benchmarks/effect-exchange/run.mjs --invocations --reverse
sh scripts/check.sh portable-tasks
node --test --test-reporter=tap --test-name-pattern='rotates a full worker' consumer/javascript/tests/worker-reuse.test.mjs
```

## 2026-12-29 — Directory delivery and named arguments

Local 0.5.1 changes on `d55370b`, macOS arm64, Rust 1.98.0 and Node
24.6.0. Three [directory tests](../../consumer/javascript/tests/report-directory.test.mjs)
initially delivered a page without consulting its owner again after
verification. Two replaced the publication while verification was
returning, including a replacement with the same ID. The third owner
withdrew the grant on the final lookup, which the old reader skipped.
All three now withhold the page. The replacement's rows were never read.
The new check also caught a change that the
[attribution test](../../consumer/javascript/tests/result-sources.test.mjs)
had intended to trigger on the next page. We exercised both boundaries
separately. The first refused delivery with `snapshot_expired`, the second
reported `snapshot_changed` at the next request. The combined counts still
have an independent check after the final page.

The four report test files and the attribution tests passed **64/64** in
each pairing of the [archived 0.5.0 artifacts](0.5.0-macos-arm64.json)
and locally built 0.5.1 packages. The same current reader ran in each
case with an offline installation of the selected Bridge. Each test used
its own local observations. No installed downstream application was driven.

### Source hints before execution

Removing `snapshot` in the [JavaScript](../../consumer/javascript/publish.lese)
and [Tauri](../../hosts/tauri/examples/form.lese) tasks gave the misleading
hint `expected scalar parameter type`. Both hosts accept the native type.
`LSE1204` now asks for a parameter type at the same closing parenthesis.
In the printing, arithmetic and publication tasks, omitting a label on
a literal or nested call gave only `expected argument name` or `expected ':'`.
The new hints show `name: value` without guessing the label. In `fmt`,
`check` and `run`, all 18 rejections retained the code, byte span and
line and column range, with empty stdout. The corrected printing task
still emitted two lines and ten trace records.

The 0.5.0 and local CLIs formatted 96 tracked sources identically.
The inputs were 48 files at Kyuubiki `502e07af`, three at Gewyvern
`589b56ba` and 45 at Lese `d55370b`. All outputs passed `fmt --check`.
This comparison only checked source formatting.

For the generated inventory task, seven source mistakes across fresh,
sequential v1 and sequential v2 workers with default, v1 and v2 diagnostics
gave 63 rejections, zero callbacks and unchanged ledgers. A separately
submitted valid task in each configuration reserved once, verified two
Effects and retained 9,988 Fuel. The wire error stayed generic.

```sh
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
node --test --test-reporter=tap --test-name-pattern='directory replaced after verification|directory owner can retire' consumer/javascript/tests/report-directory.test.mjs
node --test --test-reporter=tap consumer/javascript/tests/report-*.test.mjs consumer/javascript/tests/result-sources.test.mjs
cargo test --locked --offline --profile lean -p leselang-syntax missing_parameter_type_leaves_the_type_domain_to_the_host
cargo test --locked --offline --profile lean --target-dir target -p leselang-syntax --lib literal_arguments_keep_their_token_without_relabeling_a_stray_comma
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test embedding_diagnostics positional_values_and_calls_explain_the_named_form_before_dispatch -- --exact
```

### Older callers on the same sources

With the 0.5.0 Node caller at `dea5b4e` unchanged, all four offline
Bridge and worker pairings passed **794/794** each. All six operation
records and four lost-reply observations matched, including retained
writes. The [Rust caller](../../hosts/registered/tests/consumer/) kept
each revision's original lockfile. Its output was byte-identical across
`dea5b4e`, `d55370b` and the local host for all 15 GUI cases and the
two-Effect report with 9,995 Fuel left. Six worker builds gave identical
output for each of `--describe` and `--describe-operations`.

The language and independent Rust Consumer groups passed 2,461 and
1,118 tests. The SDK, Tauri frontend and current Node Consumer passed
591, 115 and 855 respectively. Rust, Node and C# agreed on the 15 GUI
and six operation cases. Python, C and C++ agreed on five shared cases.
The browser, Wasm, portable task and site groups passed. The desktop
group passed 81 tests and skipped the opt-in test opening two real
WebViews. This run covered macOS arm64 only.

### Directory delivery cost

Using the [batch fixture](../../fixtures/application-operations/batch-evidence.json)
with the existing wide rows, we alternated the old and updated readers
against the same offline Bridge and Release worker. Each page adds one
local publication lookup and one grant check. Both versions started
one worker per page and returned identical page text and contributions.

| Read | Paired median change | Pooled p95 before → after (ms) | 95% interval for p95 change (ms) |
| --- | ---: | ---: | ---: |
| First page | +0.20% | 3.94 → 4.21 | [−0.06, +0.49] |
| Three pages and attribution | −0.41% | 12.10 → 12.31 | [−0.81, +1.03] |

Each row covers four sets of four trials, 64 measured pairs per trial
after eight warmups. We resampled matched blocks of eight within trials
10,000 times. Resampling whole trials within sets also gave intervals
spanning zero. Single-page p95 rose by 0.29 ms in the first set and fell
in the next three. Pooling changes which calls fall at the 95th percentile.
The data do not establish a repeatable change in tail latency.

### First reuse and retirement

The [worker comparison](../../benchmarks/worker-reuse/README.md)
previously pooled all reused calls. The focused test first found no
per-position results in the replay. It now checks archived SDK and worker
trials, keeping the same process and arm order for each pair.

```sh
node --test --test-reporter=tap --test-name-pattern='first reuse and rotation' benchmarks/worker-reuse/tail.test.mjs
```

We compared the previous and current local 0.5.1 Release workers
(`1a595cbd69f4` and `c14cf9ffd546`, SHA-256 prefixes) with the same SDK.
Two sets of four trials per mode covered 32,768 matched pairs across
v1 and v2 inventory reads and reservations. We swapped execution order
and executable paths. Paired median changes ranged from −0.265% to
+0.297%. All eight sustained p95 difference intervals and all eight
reuse-only intervals included zero, resampling matched lifetimes.

In a separate [phase measurement](../../benchmarks/effect-exchange/README.md#trace-the-whole-invocation)
with 128 lifetimes per mode and task, call 64 took longer than call 62
in the idle-or-retire phase in **510 of 512** comparisons. Median paired
differences across the four groups were 12.75–12.98 µs in that phase.
The next process starts on call 1. For call 2 versus call 4, the extra
time was spread across start preparation, VM and Effect work. These
measurements do not isolate a single cause for the overall p95. Worker
lifetime and retirement behavior stayed unchanged.

## 2026-12-29 — Final report checks and source diagnostics

macOS arm64, Node 24.6.0 and a local 0.5.1 worker on `d55370b`. The
[syntax and source range checks](README.md#2026-12-29--argument-labels-and-source-positions)
used the same source changes.

A final snapshot or grant callback could close the view and then throw.
All six [report](../../consumer/javascript/tests/report-handoff.test.mjs)
and [attribution](../../consumer/javascript/tests/result-sources.test.mjs)
cases first returned the owner's exception. Both read modes and attribution
now preserve the exact cancellation reason. With a live visit the same
exceptions still reach the caller. No extra owner check follows a failed
snapshot lookup. A [rejected second page](../../consumer/javascript/tests/report-pages.test.mjs)
had the same problem. The reader stopped after two calls and delivered
nothing in both the cancelled and live cases.

We also ran the [display snippet](../guarded-jobs.md#pass-a-gui-snapshot-to-the-reader)
with the Consumer's GUI observer and worker. A local test injected a change
during the last owner lookup **after** the reader returned. The original
snippet displayed stale text on departure, grant withdrawal and visit
replacement. A departing owner that threw hid the cancellation. After the
change all seven cases passed, including an ordinary display, replacement
publication and live owner exception. The test captured display calls in
memory. No installed desktop window was involved.

```sh
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
node --test --test-reporter=tap --test-name-pattern='a throwing final' consumer/javascript/tests/report-handoff.test.mjs consumer/javascript/tests/result-sources.test.mjs
node --test --test-reporter=tap --test-name-pattern='a rejected page preserves' consumer/javascript/tests/report-pages.test.mjs
node --test --test-reporter=tap consumer/javascript/tests/report-*.test.mjs consumer/javascript/tests/result-sources.test.mjs
```

The last command passed 61 tests. In a separate inventory replay,
the generated reserve task had a missing comma, a bare local or an
unsupported escape. Under fresh, sequential v1 and sequential v2 workers
with default, v1 and v2 diagnostics, all 27 invalid submissions kept the
existing source rejection and issued zero callbacks. Each host received
one separately corrected program and verified two Effects, one reservation
and 9,988 remaining Fuel.

### Fresh worker comparison

The [paired inventory driver](../../benchmarks/inventory/README.md) used
the same SDK, ledger, lockfile and Rust 1.98.0 Release profile. Each set
used four trials of 256 pairs per task after 32 warmups. Call order and
executable paths were reversed. Values are paired median changes relative
to the indicated earlier worker. A positive change means more time.

| Earlier worker | Read | Reserve and read | Profiled VM local read | Profiled VM local reserve |
| --- | ---: | ---: | ---: | ---: |
| Previous local tree | +0.36% | +0.52% | −12.69% | −4.98% |
| `d55370b`, first set | +0.61% | +0.02% | +10.94% | +2.63% |
| `d55370b`, repeat | +0.20% | −0.90% | +5.40% | +2.10% |

The last two columns came from separate profiled executions. The previous
local worker reproduced the [earlier slowdown](#where-the-time-went)
against `d55370b`. Temporary timing points in disposable builds changed
the measured difference, so they did not isolate the original cost.
Separate macOS resource counts on 1,728 measured workers showed zero
major faults. Median page reclaims for the three builds differed by at
most one. Whole-process counts cannot locate a cost within the VM.
Ordinary calls showed no consistent speedup. No instrumentation or wire
changes were retained.

### Sequential worker comparison

The [inventory driver](../../benchmarks/worker-reuse/README.md#compare-two-worker-builds)
checked the same outcomes, Fuel and stock ledgers. Worker SHA-256 prefixes
were `bc4cc784` for the previous local tree, `02695924` after the parser
changes, `1a595cbd` after range resolution and `112b2273` at `d55370b`.
Each trial alternated caller order for 1,024 pairs per task after 128
warmups. The sustained measurements include 16 matched worker launches.
The other 1,008 pairs form the reused subset.

The table compares the previous local tree with the final worker. Each
row pools its own trials. The interval resamples matched worker lifetimes
10,000 times within trials. Positive p95 differences mean more time.

| Trials | Task | Paired median change | Sustained p95 before → after (µs) | p95 difference, 95% interval (µs) |
| --- | --- | ---: | ---: | ---: |
| v1, first 16 | Read | −0.05% | 235.1 → 242.8 | +7.8 [−5.0, +21.0] |
| v1, first 16 | Reserve and read | +0.03% | 308.5 → 329.5 | +21.0 [+4.9, +37.0] |
| v1, 8 interleaved with identical builds | Read | +0.05% | 361.4 → 362.7 | +1.3 [−10.1, +11.7] |
| v1, 8 interleaved with identical builds | Reserve and read | −0.07% | 493.8 → 486.6 | −7.25 [−19.4, +9.1] |
| v1, 8 rotating comparison order | Read | −0.001% | 353.5 → 357.3 | +3.8 [−11.2, +13.2] |
| v1, 8 rotating comparison order | Reserve and read | +0.03% | 503.8 → 503.3 | −0.5 [−18.2, +20.6] |
| v2, first 16 | Read | −0.22% | 286.5 → 283.0 | −3.5 [−19.8, +11.2] |
| v2, first 16 | Reserve and read | −0.14% | 408.5 → 400.9 | −7.6 [−20.6, +8.4] |

The initial v1 read difference on reused workers was +6.5 µs. In the
two follow-ups it was −1.1 and +1.8 µs. The last set rotated four
comparisons through every position, including the intermediate build
and two copies of the same worker. All four comparisons had intervals
spanning zero for both tasks, including when we resampled entire trials.
Eight separate trials per mode against `d55370b` also gave
sustained p95 intervals spanning zero. The absolute latency changed
between sets. We could not attribute the first slowdown to either
source change or establish stable tail latency.

### Compatibility on this worktree

Each of the four offline SDK and worker pairings passed all 794 tests
from the [unchanged 0.5.0 Node caller](../versioning.md#check-a-mixed-version-deployment)
at `dea5b4e`. Each matched all six operation records and four interrupted
calls, including retained effects. Both package archives matched the
earlier [public entry checks](#compatibility-and-affected-checks).
The two matrix workers and three Release workers produced byte-identical
output for each of `--describe` and `--describe-operations`.

The registered Rust caller's source tree is identical at `dea5b4e` and
`d55370b`. We kept each revision's manifest and lockfile (`serde_json`
1.0.150 and 1.0.157 respectively). The two baselines and the updated
0.5.1 host returned the same bytes for the two-Effect report (9,995 Fuel
left) and all 15 GUI observations.

The [same seven Rust groups](#compatibility-and-affected-checks) recorded
3,998 passes in total with some overlap. The SDK, frontend and current
Node Consumer passed 591, 115 and 852 tests respectively. The shared
GUI, operation and scalar checks passed, as did the browser, Wasm,
portable task and site groups. Five desktop tests initially failed
when the sandbox denied loopback listeners. The unchanged desktop group
with loopback available passed 81 tests and strict Clippy. The opt-in
test opening two real WebViews stayed skipped. We did not run Windows,
Linux or installed downstream applications.

## 2026-12-29 — Manual saves and report delivery

Local 0.5.1 work on `d55370b` used macOS arm64, Rust 1.98.0, Node 24.6.0
and Chrome 159. These are upstream regressions using the existing
applications and examples. No downstream application or account was used.

| Regression | Observed before the change | Same case after the change |
| --- | --- | --- |
| [Hand back an edit](../../consumer/javascript/browser/directory/mixed.test.mjs) | A manual 4,097-byte title followed by a shorter edit left the assistant at “保存结果未确认”. The old copy exceeded the field limit. | The new title verified at save count 2 with two user edits. Changing only byte 4,097 of the previous copy before commit kept the count at 1 and preserved both texts. |
| [Leave a report](../../consumer/javascript/tests/report-handoff.test.mjs) | Stopping during the [directory](../../consumer/javascript/tests/report-directory.test.mjs), manifest or page read replaced the caller's reason with `node_worker_cancelled`. | Each reader returned the original reason. No second page or restart followed cancellation. |
| Final snapshot and grant | Withdrawing the grant inside the final owner check still delivered the body through both `read` and `readProfiled`. | Both withheld it after exactly two pages. The final grant check adds no worker session. |
| Concurrent departure | Retiring the snapshot or grant while leaving an empty report surfaced `snapshot_expired` or `report_read_withheld`. | Both returned the caller's original reason. The reader requested no pages. |
| [Missing comma](../../crates/leselang-syntax/src/lib.rs) | A second named item prompted the user to add a closing parenthesis. | The diagnostic points to the next name and suggests a comma. A missing closing parenthesis at EOF still has its own message. |
| [Missing entry](../../crates/leselang-vm/tests/cli.rs) | The highlighted declaration was valid but `help` was null. | Text and JSON name the selected entry and suggest `--entry NAME`. The code, message and source location are unchanged. |

On [two_effects.lese](../../examples/two_effects.lese) with the first
separator removed, `check` and `fmt` changed only the diagnostic message.
On [entry_points.lese](../../examples/entry_points.lese), omitting
`--entry` or selecting `Preview` changed only `help`. The original and
updated formatters produced identical output for all 96 tracked programs
(48 Kyuubiki, 3 Gewyvern, 45 LeseLang). Each output passed `fmt --check`.

Removing a comma from the generated `reserve_stock` task stopped all nine
combinations of fresh, sequential v1 and sequential v2 workers with default,
v1 and v2 diagnostics. The worker kept its generic source rejection. Each
ledger stayed unchanged with zero callbacks. A separate corrected request
in each host reserved once, read back once and left 9,988 Fuel.

Reproduce the focused checks from the root with the [local prerequisites](../testing.md).

```sh
cargo test --locked --offline --profile lean -p leselang-syntax missing_comma_identifies
cargo test --locked --offline --profile lean -p leselang-vm --test cli missing_entry_help
cargo build --locked --offline --profile lean --target-dir target --manifest-path hosts/registered/Cargo.toml --bin leselang-agent-worker
sh scripts/check.sh browser-wasm-build
node --test --test-reporter=tap --test-name-pattern='handback saves a shorter title' consumer/javascript/browser/directory/mixed.test.mjs
node --test --test-reporter=tap --test-name-pattern="preserves the caller's cancellation reason" consumer/javascript/tests/report-handoff.test.mjs consumer/javascript/tests/report-directory.test.mjs
node --test --test-reporter=tap --test-name-pattern='final snapshot check can withdraw|leaving the view while retiring' consumer/javascript/tests/report-handoff.test.mjs
```

### Compatibility and affected checks

The unchanged 0.5.0 Node Consumer from `dea5b4e` passed all 794 tests in
each of the four original and current SDK/worker combinations. Both SDKs
were installed offline. Four interruption records and six operation records matched
the fixture in each run. The five public package entries retained their
export maps, runtime names and entry declarations. Three internal declaration
files differed. The original Rust Consumer produced identical two-Effect
output and 15 GUI records with both builds.

The following [check groups](../../scripts/README.md) passed locally.
Counts are per group and some execute the same cases.

| Groups | Observations |
| --- | --- |
| `registered`, `tauri-portable`, `language`, `consumer`, `appkit`, `macos-ax`, `smoke` | 3,994 passing Rust tests. The two opt-in measurement probes ran separately in release mode. |
| `javascript`, `node-consumer` | 591 SDK and 115 frontend tests. The current Node Consumer passed 845 tests and the three opt-in transport tests also passed. |
| `registered-gui`, `operation-evidence`, `dotnet-consumer`, `scalar-consumers` | Rust, Node and C# each matched the expected observations and retained effects in 15 GUI cases and six operation cases. Python, C and C++ agreed on five scalar cases. |
| `browser-consumer`, `browser-wasm`, `portable-tasks`, `site` | Five browser and 92 Wasm group tests, 62 portable task tests and seven site tests passed. |
| `tauri-desktop` | The desktop build, 81 tests and strict Clippy passed. The test that opens two live WebViews stayed opt-in and was skipped. |

This run did not exercise interactive desktop windows, Windows or Linux.

### Cost of decoding inventory parameters

The [registry](../../packages/javascript/src/operations/index.ts) keeps
the admitted parameter names in declaration order. It decodes fresh
arguments and checks the current grants on every dispatch. The same 55
registry, interface, direct task and stock checks passed on both builds.
The two local npm archives differed only in the compiled registry.

The direct measurements used the generated stock binding in two offline
installations, alternating order across 224 pairs after 48 warmup pairs,
then swapping installations and repeating. Each batch started with a
fresh ledger. The balance, ticket sequence and items were checked after
timing. The medians below cover 448 batch means, excluding the VM and IPC.

| Measured work | Calls per batch | Before | After |
| --- | ---: | ---: | ---: |
| Bind the three operations | 256 | 4,994 ns | 4,619 ns |
| Read the balance | 1,024 | 541 ns | 432 ns |
| Reserve and read back | 512 | 2,187 ns | 1,570 ns |

The [installed SDK comparison](../../benchmarks/worker-reuse/README.md#compare-two-installed-sdk-builds)
used one release worker. Two sets of four trials per mode covered 32,768
pairs across the two tasks and sequential v1 and v2. Each invocation
checked the outcome, Fuel and ledger. Sustained paired medians ranged
from 0.89% faster to 0.79% slower. All eight sustained p95 difference
intervals included zero. With a fresh worker per call, 512 pairs per
task gave median read times of 2.606 and 2.609 ms and reserve times of
2.730 and 2.739 ms. The local registry savings did not produce a
repeatable end-to-end speedup.

### Comparison with the original 0.5.0 host

The [inventory tasks](../../benchmarks/inventory/README.md) ran against
two matching SDK and Release worker pairs. The control came from
`dea5b4e`. The other pair used this local 0.5.1 tree on `d55370b`.
The stock methods, generated bindings, programs, verifier, grants and
expected outcomes were identical. Both SDKs were installed offline.
This comparison includes all intervening changes, including the lockfiles.

Each cell gives p50 / p95 in microseconds with profiling off. Fresh calls
started a worker for each invocation. Each sequential row includes 128
process launches per side. We alternated first callers and reversed the
build order. Every call checked the outcome, Fuel and independent ledger.

| Task | Worker | Pairs | 0.5.0 | Local tree |
| --- | --- | ---: | ---: | ---: |
| Read | Fresh | 512 | 2,440 / 2,925 | 2,444 / 2,961 |
| Reserve and read | Fresh | 512 | 2,546 / 3,072 | 2,547 / 3,033 |
| Read | Sequential v1 | 8,192 | 121 / 302 | 120 / 304 |
| Reserve and read | Sequential v1 | 8,192 | 164 / 353 | 164 / 350 |
| Read | Sequential v2 | 8,192 | 117 / 296 | 116 / 271 |
| Reserve and read | Sequential v2 | 8,192 | 153 / 340 | 153 / 339 |

Only one of eight sequential p95 differences excluded zero with
[10,000 block resamples](../../benchmarks/worker-reuse/tail.mjs).
The second v2 read set improved by 26.9 µs. The first set and all eight
comparisons excluding launches had intervals spanning zero.

#### Where the time went

The [Node phase replay](../../benchmarks/inventory/typescript.mjs)
used 512 more pairs per task. The reserve-and-read registry dispatch
median fell from 20.73 to 19.04 µs. The application verifier took
3.13 µs on both. The profiled worker waited about 1.64 ms for readiness
after spawning. These separate measurements cannot be added to recover
the latency of an ordinary call.

To check a slower profiled phase, we held the SDK fixed and exchanged
equal-length worker paths halfway through four 256-pair trials.
Compared with 0.5.0, the paired median for read compilation rose 3.70%
and VM-local reservation time rose 6.16%. Against `d55370b` with the
same lockfile, read compilation had a flat paired median. VM-local
read and reservation medians moved from 11.42 to 14.36 µs and 20.25 to
22.33 µs. The corresponding ordinary fresh calls moved −0.07% and
+0.08% at the paired median. Four more sequential sets against `d55370b`
covered 65,536 pairs, with paired medians from −0.31% to +0.55%.
The v2 reservation p95 rose by 17.37 µs in one set (95% interval
+8.04 to +33.58 µs). Its other three sets moved −7.00, −6.96 and
−2.79 µs with intervals spanning zero. The cause of the extra time
inside the profiled worker remains open.

The [independent Rust host](../../consumer/examples/inventory_bindings/main.rs)
checked both manual and generated bindings in each build. Across 400
batch means of 100 invocations, the generated read median moved from
477 to 473 ns and reserve-and-read from 1,900 to 1,891 ns compared with
0.5.0. This path has no worker transport.

#### Directory and tracing

The [three-application route](../../benchmarks/session-log.md#three-application-directory)
used each version's Node applications and Release worker. Four trials
of 60 measured routes followed six warmups each. Off, info and debug
rotated through all six orders. Each level retained 264 edits and 264
saves per version including warmups. Every route took 2, 2 and 10
Effects and emitted 0, 14 or 76 events respectively.

| Level | 0.5.0 p50 / p95 (ms) | Local p50 / p95 (ms) |
| --- | ---: | ---: |
| Off | 11.949 / 13.554 | 11.710 / 13.420 |
| Info | 12.067 / 13.889 | 11.878 / 13.621 |
| Debug | 12.352 / 14.056 | 12.187 / 13.893 |

With the same three [directory entries](../../fixtures/discovery/v1.json)
and no dispatched task, resolving the editor took 1.328 / 1.775 → 1.332 /
1.750 µs. Changing the selection revision and reading its event took
4.958 / 8.183 → 4.931 / 7.882 µs. These are p50 / p95 of 1,536 batch
means per side, each over 128 operations. The p95 moved both ways
across eight runs. These local measurements leave the [clean candidate
check](../roadmap-0.6.0.md#4-qualify-the-same-candidate) open.

## 2026-12-29 — Draft decisions and independent readback

Local 0.5.1 working tree based on `d55370b`, macOS 27.0.1 arm64,
Rust 1.98.0, Node 24.6.0 and Chrome 159. These checks extend the
[earlier diagnostics and lifetime checks](#2026-12-29--diagnostics-and-application-lifetime).

| Focused regression | Before | After |
| --- | --- | --- |
| [Name in a scalar expression](../../consumer/tests/embedding_diagnostics.rs) | A misspelt `answr` in `to_string(value: answr)` looked like a purity error. | The unbound local is identified at the reference. An in-scope GUI object still fails the scalar check. |
| [Function declarations](../../consumer/tests/embedding_diagnostics.rs) | An invalid or repeated entry parameter blamed a helper, even in a single-function file. | The diagnostic identifies the function parameter without guessing its role. |
| [Native helper calls](../../crates/leselang-hir-core/tests/typed_catalog_program.rs) | Passing a snapshot instead of an object, or passing an Effect directly, produced the same demand for a pure scalar. | A type mismatch points to the declared parameter type. An Effect gets a purity error. |
| [Editing during a decision](../../consumer/javascript/agent/draft-decision-checks.mjs) | A further control read masked a refusal or an invalid index with `workflow_observation_changed`. | The verified inspection survives. Refusal and invalid index keep their own errors with zero further reads or writes. A valid choice still checks freshness and stops on a change. Cancellation takes precedence. |
| [Registered readback](../../packages/javascript/test/registered-host.test.mjs) | Verifying one report serialized six inventories. | Four serializations, two from the report and two from fresh application reads. Every control is still read before execution, at attachment and at verification. |

The [draft](../../consumer/javascript/browser/draft-decision-acceptance.mjs)
also ran in offline Chrome with the original and updated decision logic.
With the decision pending, the driver changed the title and dispatched an
input event. Both the DOM and the model kept that title, with one input
and zero saves. Only the new run reported `workflow_decision_declined`.
Replacing the button before a valid choice still stopped the workflow.

With the original and updated CLI, both valid [guide examples](../language.md)
passed. Four editing mistakes changed only the JSON diagnostic message.
The code, byte span and line and column ranges were identical. The formatter
also produced identical output for 96 committed sources, including 51 from
two downstream projects. Each output passed `fmt --check`. No downstream
application ran.

Reproduce the focused checks from the root with the existing worker and
Wasm prerequisites built.

```sh
cargo +1.98.0 test --locked --offline --profile lean --target-dir target \
  --manifest-path consumer/Cargo.toml --test embedding_diagnostics
cargo +1.98.0 test --locked --offline --profile lean --target-dir target \
  -p leselang-hir-core --test typed_catalog_program
npm run build --prefix packages/javascript
node --experimental-wasm-jspi --test --test-name-pattern="an edit during a decision|the independent agent chooses the draft action" \
  packages/javascript/test/workflow-decision.test.mjs consumer/javascript/tests/draft-decision.test.mjs \
  consumer/javascript/browser/wasm-transport.test.mjs
node --test --test-name-pattern="one canonical snapshot|a custom readback|a direct snapshot" \
  packages/javascript/test/registered-host.test.mjs
sh scripts/check.sh browser-wasm
```

### Registered application readback costs

The [article benchmark](../../benchmarks/registered-host-report.mjs) compared
two SDK builds differing only in the three registered application, evidence
and host modules. `--application-direct` passes the SDK connection itself.
`--application-host` keeps the custom wrapper. `--application-observe`
measures the public reader alone. The first two modes include one submission,
verification and an independent readback. Both reject a later manual edit.
These are warm in-memory measurements, excluding worker IPC and rendering.

Each mode and size used 16 pairs of separate Node processes, alternating
build order, with 64 warmups and 16 batches of 24 calls per process.
A separate set of 16 pairs timed the same 384 calls individually. The
columns below pool 256 batch means or 6,144 individual timings per build.
The last column counts pairs with lower single-call p95.

| Mode | Controls | Median batch mean (µs) | Single-call median (µs) | Single-call p95 (µs) | Lower p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Direct | 4 | 133.5 → 109.7 | 135.1 → 110.5 | 199.6 → 170.4 | 16/16 |
| Direct | 48 | 1,036.1 → 793.2 | 1,038.0 → 787.2 | 1,262.0 → 968.1 | 16/16 |
| Wrapped | 4 | 131.4 → 127.1 | 135.2 → 129.1 | 200.7 → 194.8 | 11/16 |
| Wrapped | 48 | 1,030.2 → 966.1 | 1,038.2 → 964.8 | 1,274.2 → 1,153.2 | 11/16 |
| Observe | 4 | 15.2 → 11.6 | 15.7 → 12.3 | 19.9 → 18.9 | 12/16 |
| Observe | 48 | 168.1 → 127.2 | 163.5 → 124.4 | 225.3 → 184.0 | 15/16 |

The first change alone left the wrapper roughly flat. Copying the seven
validated fields explicitly into public rows improved that path, with more
variation across pairs than the direct path. An additional 252 comparisons
covered static and dynamic registrations, same-build and mixed SDK copies,
manual changes, replacements and size limits. The 138 accepted and 114
rejected observations matched the control, including reader counts. These
observation checks dispatched no work.

### Earlier application and current hosts

We [installed each package offline](../versioning.md#check-a-mixed-version-deployment)
and ran the unchanged Node application from `dea5b4e` with the 0.5.0 and
working-tree SDKs and workers in all four combinations. The original Rust
job executor and Wasm file stayed fixed. Each combination passed 794 tests
with zero skips. The four interruption and six operation records matched
the original fixtures. An initial control run had nine setup failures.
The archive needed its own schemas and the adapter launched by Rust needed
to resolve the same installed SDK as the test process. We checked both
resolved files before retesting with unchanged application sources.

All five public package entries kept the same export map, runtime names
and entry declaration bytes. Three internal declaration files changed.
The unmodified Rust Consumer from `d55370b` produced byte-identical
two-Effect and 15-case GUI output against that revision and this tree. The current
Rust, Node and C# Consumers also agreed on all 15 GUI and six operation
cases. Python, C and C++ matched all five shared scalar cases.

On this Mac, the language and independent Rust Consumer groups passed
2,455 and 1,115 tests respectively. The current JS SDK, Tauri frontend
and Node Consumer passed 590, 115 and 838 tests. The desktop build,
Clippy and 81 tests passed. The interactive two-WebView check stayed
unrun. The two opt-in Rust measurement probes and three Node process
tests ran separately. These local results exclude Windows, Linux, live
model services and downstream application execution.

## 2026-12-29 — Diagnostics and application lifetime

These checks used the 0.5.1 working tree based on `d55370b`, Rust 1.98.0,
Node 24.6.0 and Chrome 159 on macOS 27.0.1 arm64. Each row started with
a failing test. The same focused command passed after the change.

| Reproduction | Before | After |
| --- | --- | --- |
| [Incomplete quoted text](../../crates/leselang-syntax/src/lib.rs) ending in an escaped quote | Both `LSE0003` and `LSE1108` pointed to one token. | One `LSE0003`. An invalid escape in a closed string still produces `LSE1108`. |
| [Pure helper](../../consumer/tests/embedding_diagnostics.rs) expecting an integer | A string argument blamed the host. The first correction lost the distinction between wrong type and an Effect inside the argument. | The two cases identify the helper type and purity errors separately. Actual host type errors keep their message. All retain `LSC0001`, the call range and zero host calls. |
| [Empty registry](../../hosts/tauri/tests/gateway.rs) after cancellation | The legacy entry could report success with zero Effects. A retired gateway could return an empty observation after reopen. | Both entries reject completion. The old gateway stays retired. A fresh session reads the empty list. One inventory request per visit, zero writes. |
| [Attachment, preview or carrier failure](../../packages/javascript/test/registered-host.test.mjs) followed by a detach error | Cleanup hid the original failure. | Both execution APIs preserve the first error. Early failures leave zero writes. A committed click remains exactly once. Failed cleanup alone still prevents verification. |
| [Cancellation inside guard capture](../../packages/javascript/test/workflow-decision.test.mjs) | A second application read ran during cancellation. | One capture, zero further probes, decisions or executions. |
| [Rebinding a save button](../../packages/javascript/test/dom.test.mjs) while a manual or agent save waited | The old binding replaced the new success message with its failure. | The new success message survives. The original agent still gets `uncertain`. |

The last case also ran in an isolated offline Chrome page. Before the fix,
the old callbacks appended `dom_action_cancelled` or `dom_control_disposed`
after `saved`. Afterward both paths displayed only `saved`. In each case the
old binding wrote zero times and the new one once. This was a DOM check,
separate from desktop compilation and transport tests.

Run these from the repository root with the pinned dependencies installed.

```sh
cargo +1.98.0 test --locked --offline --profile lean --target-dir target \
  -p leselang-syntax --lib tests::unterminated_strings_have_one_diagnostic_even_after_an_escaped_quote -- --exact
cargo +1.98.0 test --locked --offline --profile lean --target-dir target \
  --manifest-path consumer/Cargo.toml --test embedding_diagnostics pure_helper_argument_failures_do_not_blame_the_host -- --exact
cargo +1.98.0 test --locked --offline --profile lean --target-dir target \
  --manifest-path hosts/tauri/Cargo.toml --no-default-features --test gateway an_empty_registry
npm run build --prefix packages/javascript
node --test --test-name-pattern="detach failure preserves|retaining a short report|retains bounded report|rediscovery retires" packages/javascript/test/registered-host.test.mjs
node --test --test-name-pattern="cancelling during observation capture" packages/javascript/test/workflow-decision.test.mjs
node --test --test-name-pattern="a disposed .* save cannot replace" packages/javascript/test/dom.test.mjs
```

The CLI checked 45 tracked programs with a final incomplete helper string
appended in memory, once with LF and once with CRLF. All 90 diagnostics
had the expected byte span and character range. For a separate compatibility
check we read unmodified committed source from two downstream applications
(48 and 3 files) and this repository (45). The original and updated
`leselang fmt -` accepted all 96 inputs with byte-identical output. Each
output passed `fmt --check -`. No downstream program ran.

We also built the unchanged registered Rust Consumer from `d55370b` with
the original and updated Rust sources. The two-Effect report (9995 remaining
Fuel) and all 15 GUI observations matched byte for byte. The new Rust, Node
and C# Consumers agreed on the same 15 GUI cases and six operation cases.
These are local checks with controlled applications. They exclude interactive
desktop sessions, live models, Linux and Windows.

### Bounded report retention

The [registered host](../../packages/javascript/src/agent/registered-host.ts)
used to encode every returned string to decide whether to keep it for
diagnosis. The focused test measured one full encoded copy before verification,
then zero when the UTF-16 length alone proved the text fit. Larger inputs
still use an exact byte check. Across 39 before/after pairs the retained
text and verification result matched, including a valid 128 KiB multibyte
report, an extra byte, malformed JSON and isolated surrogates. Rediscovery
continues to retire pending evidence on both identical and failed refreshes.

We compared two builds differing only in report retention on the existing
[article benchmark](../../benchmarks/registered-host-report.mjs). The
default host observes the fixture directly. `--application-host` adds the
registered application adapter. Both measure execution and verification
with one submission and two independent observations per run. These timings
exclude worker IPC and browser rendering.

Each of two trials used eight paired processes per mode, reversing the
initial order for the second trial. Each process warmed up for 64 calls
and alternated the builds for 16 batches of 24 calls per case. The table
shows the median and p95 of the 256 batch means in microseconds per call.
The paired change is the median of 16 within-process median changes.

| Host | Controls | Report bytes | Median before → after (µs) | Batch p95 before → after (µs) | Paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Direct | 4 | 1,202 | 94.10 → 91.14 | 115.01 → 111.17 | −3.79% | 15/16 |
| Direct | 48 | 12,354 | 645.34 → 617.68 | 700.40 → 725.07 | −4.27% | 15/16 |
| Application | 4 | 1,202 | 128.33 → 125.59 | 148.69 → 145.57 | −1.69% | 10/16 |
| Application | 48 | 12,354 | 1,007.62 → 975.11 | 1,111.14 → 1,052.62 | −2.44% | 16/16 |

The 48-control direct host had a higher pooled batch p95. The two trials
moved in opposite directions (727 → 749 µs and 676 → 657 µs).
For a separate measurement, a temporary copy of the benchmark kept the
64 warmups and timed 384 single calls per build and case in each of 16
paired processes. In the same row order as above, single-call p95 over
6,144 calls per build and case was 138 → 135, 773 → 760, 187 → 184 and
1,272 → 1,225 µs. Only 11 of 16 pairs improved single-call p95 for the
48-control direct host. The copy removal is reproducible. Tail latency
varied between processes.

## 2026-12-29 — Handing back an edited draft

On macOS 27.0.1 arm64, a development tree based on `7e864cd` used
Rust 1.98.0, Node 24.6.0 and Chrome 159.0.8154.113. This trial follows
the [0.5.1 baseline](README.md#2026-12-21--leselang-051-release-candidate).
The [mixed test](../../consumer/javascript/browser/directory/mixed.test.mjs)
paired an independent Rust catalog, a Node service and a Wasm editor.
Chrome delivered real input events to the sandboxed document. The driver
checked its title, input events, saved text, count and receipt separately
from the agent report.

Before the change the held remote save stopped correctly, but the
document offered no way to delegate the remaining work. A second failing
test changed the page after verification without firing an input event.
The UI still claimed the new title was saved. The editor now rechecks
the live copy before displaying confirmation. A startup check also found
the title visible while the first transport was opening, before the
takeover listener existed. The editor now reveals the input only after
installing that listener.

Chrome accepted a multibyte title of 4,097 UTF-8 bytes in the text
field. The assistant declined it before execution but the page reported
an uncertain save. The editor now explains that nothing was submitted
and keeps the entire title available for editing or manual saving.

| Interruption or decision | Observed result | Saves in the original page |
| --- | --- | ---: |
| Edit before the remote save, then explicitly hand back | The user text survived. The local agent verified it without a third input event. A synthetic click did nothing. | 1 |
| Remote save committed, delivery held, edit away and back | A confirmed copy verified read-only. With a pending receipt the result stayed unconfirmed. The delayed delivery was discarded. | 1 in each case |
| Edit away and back during a local save | The held click was rejected. A fresh grant saved the current copy. | 0, then 1 |
| Edit away and back during local verification | The old reply could not complete the new edit. A fresh grant verified the saved copy read-only. | 1, then 1 |
| Page changes its own title without an input event | A change before commit blocked the save. A change before delivery left the earlier copy intact. Neither claimed the current title. | 0 or 1 |
| Previous save pending with different new text | No new submission. | 1 |
| Local transport unavailable | No assistant save. Manual save remained usable. | 0, then 1 |
| Hand back 4,097 and 9,000 UTF-8 bytes, then 4,096 | Both overlong titles stayed intact without submission. The last title saved exactly as typed. | 0, 0, then 1 |

The interrupted transfers read the upstream selection once. The local
agent used a new task in the same open page. The original plan stayed
spent and the old reference could no longer invoke the editor. In the
[standalone directory](../../consumer/javascript/browser/directory/acceptance.mjs)
the original successful run stored `document-7` at count 1. After another
plan was cancelled, local handback saved `保留手写草稿` at count 2 with
directory tracing off and on. The old plan remained cancelled.

One traced browser run failed before typing. The parent had focus on
the frame but the title field did not have focus inside it. Moving
the frame during scrolling reproduced the same failure. The acceptance
driver had measured the click before the next paint. It now measures
after the scroll and sends one click. The [focus regression](../../consumer/javascript/browser/directory/mixed.test.mjs)
checks one actual input event on the moved frame. This rules out stale
coordinates in that case without attributing every focus loss to it.
Three additional browser contexts each ran the standalone directory
with tracing off and on. In all six runs the same two titles appeared in
order and the counter ended at two saves.

`sh scripts/check.sh browser-wasm` passed 3 relay tests, 60 transport
and workflow tests, 27 mixed directory tests and the Chrome acceptance
run. The 27 include 10 new handback cases and the focus regression.
`sh scripts/check.sh node-consumer`
passed the 838-test JavaScript suite without skips. To repeat the new
cases after the browser build, run the following from the repository root.

```sh
node --test --test-reporter=tap --test-name-pattern='handback' consumer/javascript/browser/directory/mixed.test.mjs
```

The trial used a deterministic offline provider, local test data and an
in-memory draft. It did not resume a closed page, restore remote authority,
test live inference or qualify a new release.

## 2026-12-21 — Tracing across owner restart

On macOS 27.0.1 arm64 a development tree based on `a2d47d8` used
Rust 1.98.0, Node 24.6.0 and Chrome 159.0.8154.112. Each
[grant owner](../../consumer/javascript/browser/directory/trace-owner.mjs)
paired a native Rust catalog, a Node service with a registered worker
and three successive Wasm editors. A fresh caller ran one workflow per
document. The [driver](../../consumer/javascript/browser/directory/trace-acceptance.mjs)
waited for the owner process to exit before launching its replacement.
It kept the old pages open and read their controls again after the
replacement finished.

| Delivery after the editor saved | Caller | Final editor call event at debug level | Edits / saves |
| --- | --- | --- | --- |
| Disconnect with the verification reply still in the page | Cancelled, no result | `ended_without_reply` | 1 / 1 |
| Release the verified outcome after the caller left | Cancelled, no result | `late_reply_discarded` | 1 / 1 |
| Complete a newly approved workflow | Verified | `call_verified` | 1 / 1 |

Both interruptions produced `delivery_cancelled` before the workflow
ended. The caller reported `dependency_retired`, the last step reported
`caller_left` and possible partial effects stayed true. The owner observed
the adapter settle **after** the caller stopped. Killing the owner before
that observation could leave the disposition unknown. The test covers
retained controls in live documents and a process restart between trials.
It makes no durability claim for browser storage.

All three cases ran on both sides of a restart with logging off, at debug
level, with a subscriber throwing after each record and with 260 denied
approval checks filling the first dispatch batch. All 24 documents began
empty and retained one edit and one save each. Each owner read the native
selection three times. The same plan returned `spent` on reuse. Copied
references were stale. The old call record and its individual call,
trace, grant and context labels could not exercise a new grant.

The [shared check](../../consumer/javascript/agent/directory/check-trace.mjs)
matched three calls to three VM sessions, with 2, 2 and 10 accepted
Effects and 62 VM records per traced workflow. The overflow marker
accounted for the omitted denials. Traces excluded arguments, values
and authority. With logging off there were no records. A separate
[cold recovery](../account-pairing.md#follow-the-host-session) without
logging recovered the Rust writer's original receipt in Node with new
read authority. Independent SQLite inspection found one job, one
document and zero recovery submissions.

The focused tests first found zero Rust VM records instead of ten. The
mapped host lacked `start_logged` and the logging re-export. The browser
completed before the hold. The checker initially accepted a mismatched
caller and premature delivery, and required a verified workflow for
the missing-reply case. The panel stopped at `delivery_cancelled` for a
settled call. Each focused check passed after its corresponding change.
With the [build prerequisites](../../consumer/javascript/browser/README.md#pair-a-native-catalog-with-a-browser-editor)
in place, rerun from the repository root.

```sh
cargo test --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --test interface_mapping logged_task
cargo build --locked --offline --profile lean --target-dir target --manifest-path consumer/Cargo.toml --example directory_catalog
node --test --test-reporter=tap --test-name-pattern='mapped Rust VM' consumer/javascript/tests/directory-native.test.mjs
node --test --test-reporter=tap --test-name-pattern='real worker records' consumer/javascript/tests/directory-log-process.test.mjs
node --test --test-reporter=tap --test-name-pattern='held verification' consumer/javascript/browser/directory/mixed.test.mjs
node --test --test-reporter=tap --test-name-pattern='grant owner restarts' consumer/javascript/browser/directory/mixed.test.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions lost_reply rust node per_request
node benchmarks/directory-log.mjs --warmup 0 --samples 6
```

`language` passed 2,451 checks and `consumer` passed 1,112 with the
inventory build-time probe ignored by default. Both passed strict Clippy.
`smoke` passed. `node-consumer` passed 838 Consumer tests and
`javascript` passed 578 SDK and 115 Tauri frontend tests.
`browser-wasm` passed 3 server, 60 transport and workflow, and 16 mixed
directory tests plus Chrome acceptance. `operation-evidence` matched six
existing Rust, Node and C# cases. The new matrix ran on macOS only.
The [separate Node measurements](../../benchmarks/session-log.md#three-application-directory)
used the same Effect counts. Local evidence is under
`target/verification/cross-host-log.tmPoy6/`.

## 2026-12-21 — Host session recovery

On macOS 27.0.1 arm64, a development checkout based on `a2d47d8`
ran the [host session trial](../account-pairing.md#follow-the-host-session)
with Node 24.6.0, Rust 1.98.0 and the 0.5.0 protocols. The local
application owned two opaque profiles, independent of the supervisor,
restart notes and jobs. The writer and its peers exited. Each new launcher
paired a JavaScript reader with a read-only Rust or Node executor.
The trial used private temporary storage and simulated display callbacks.
It exercised no external identity provider, real user account or browser UI.

The reader paused after verification and before delivery. A separate read
reached the application but awaited publication. The owner switched from
the first account to the other and back. For each of the [six event orders](../../fixtures/discovery/delegation-account-v1.json)
it delivered the old login, logout and deferred result across three
boundaries. These were the first login to the other account, the other
account to the returning login, and the first login directly to the returning
login. The held pipe resumed during the last replay. Each old handle with
a current grant returned `not_found`. Each current handle with an old
grant returned `permission_denied`. The earlier read ended with
`account_changed` and no observation. The active grants remained usable.
Closing the owner cleared displayed and queued updates.

| Case | First request | Second request | Jobs | Documents | Recovery submissions |
| --- | --- | --- | ---: | ---: | ---: |
| `lost_reply` | succeeded | unknown, reservation only | 1 | 1 | 0 |
| `same_goal_twice` | succeeded | succeeded, distinct receipt | 2 | 2 | 0 |
| `other_completed` | unknown | succeeded | 1 | 1 | 0 |
| `other_after_failure` | failed | succeeded | 2 | 1 | 0 |
| `superseded` | succeeded | succeeded, later edition | 2 | 2 | 0 |
| `other_environment` and `other_target` | unknown | succeeded elsewhere | 1 | 1 | 0 |

Each row gives counts for one store. For all seven cases the
[cold demo](../../consumer/javascript/agent/delegation-cold-demo.mjs)
ran both proof rules with all four combinations of writer and replacement.
The 56 stores yielded 336 cold reads interrupted before delivery, 672
refused assignments to the wrong subject, 1,008 blocked updates and zero
new submissions during recovery. The original result remained unknown
when only the second writer reached the same goal. The two conclusions
were `goal_met` and `unresolved`. Independent SQLite checks matched both
receipts to their intents and retained documents. The database, notes
and profile records stayed byte-identical across recovery.

The [pairing test](../../consumer/javascript/tests/directory-account.test.mjs)
first failed with `account_required`. Replaying an old sign-in then
incorrectly aborted the live grant. Another failing test caught a newer
login overwritten during a revocation callback. With an application
logout listener registered first, a handler ran once while the host
signal had already ended. Checking both paired endpoints at dispatch
reduced the count to zero and prevented another grant during logout.
The [cold tests](../../consumer/javascript/tests/delegation-host-sessions.test.mjs)
first failed with `invalid_trial`, then exposed a missing return-visit
check and a displayed receipt left behind on close. A missing profile
store now reports `identity_source_unavailable`. Exchanging the account
assignments produces `restart_not_eligible`. Neither case falls back to
the note. The [installed Bridge check](../../consumer/javascript/tests/installed-jobs.test.mjs)
initially failed to load an optional module in the legacy launch. It now
runs the earlier modes without that module and checks a single write
with the module installed and no standalone worker.

```sh
node --test --test-reporter=tap --test-name-pattern='delayed login and logout' consumer/javascript/tests/directory-account.test.mjs
node --test --test-reporter=tap --test-name-pattern='host ends authority' consumer/javascript/tests/directory-account.test.mjs
node --test --test-reporter=tap --test-name-pattern='login triggered by retirement' consumer/javascript/tests/delegation-host-sessions.test.mjs
node --test --test-reporter=tap --test-name-pattern='all six orders' consumer/javascript/tests/delegation-host-sessions.test.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions same_goal_twice rust node per_request
node consumer/javascript/agent/delegation-cold-demo.mjs --host-sessions other_completed node rust goal_state
```

The five focused files passed 93 tests. Local logs, the matrix driver
and all 56 reports are under `target/verification/host-session.QbU5Nb/`.
`sh scripts/check.sh consumer` passed 1,111 Rust checks and strict Clippy.
The inventory build-time probe remained ignored by default.
`sh scripts/check.sh node-consumer` passed 837 Node Consumer tests,
including the installed Bridge trial. `javascript` passed 578 SDK and
115 Tauri frontend tests. `operation-evidence` matched all six existing
Rust, Node and C# scenarios. Separately, `browser-wasm` passed three
server, 60 transport and workflow, and 14 mixed-directory checks plus
offline Chrome acceptance. The C# and browser checks covered existing
workflows. Only the Rust and Node executors ran this session matrix.

## 2026-12-21 — Mixed directory

On macOS 27.0.1 arm64, a working tree based on `a2d47d8` paired a
[Rust 1.98.0 process](../../consumer/examples/directory_catalog.rs), a
Node 24.6.0 service with the registered worker and a sandboxed Wasm
editor in Chrome 159.0.8154.112. One Node owner kept the directory
and grants. Only the invitation page used loopback. The embedded editor
had an opaque origin and `connect-src 'none'`. The test driver used
Chrome to operate the pairing controls and inspect the actual documents.
Application calls used the [page relay](../../consumer/javascript/browser/directory/editor-server.mjs).
No VM, public SDK or worker frame changed.

The caller found the late service, pinned all three instances and
received `document-7`, `ready`, `document-7` after 2, 2 and 10 accepted
Effects. With no save grant the route stopped before its first read.
With permission it read the title once, edited once and saved once.
Repeating the same plan returned `spent`. The native counter advances
in the title method. The independent browser read counted input events
and read the current title, saved title, save count and acknowledgement.

The [same three boundaries](../../fixtures/discovery/v1.json) ran for
each column below. Values are **edits / saves** in the original editor.
The two selections kept identical title bytes through revisions 0, 1 and 2.

| Interruption | Selection A → B → A | Rust killed and restarted | Editor disconnected and replaced |
| --- | ---: | ---: | ---: |
| Before edit | 0 / 0 | 0 / 0 | 0 / 0 |
| After edit, before save | 1 / 0 | 1 / 0 | 1 / 0 |
| After save, before delivery | 1 / 1 | 1 / 1 | 1 / 1 |

All nine callers returned `cancelled` with `dependency_retired`,
possible partial effects and no result for the write. In the first two
rows a [test-only entry](../../consumer/javascript/browser/directory/view/controlled.mjs)
held a real Wasm request until the editor observed cancellation. Delivery
to its original bridge then returned `rejected`. In the third row the
launcher held an already verified report before delivery to the caller.
The trace recorded one `late_reply_discarded` and no verified editor call.
These checks order observation at the destination. Cancellation at the
caller alone cannot establish whether a remote save committed.

- Rust had read the title once before exit. Its replacement started
  with zero reads. Both replacement paths rejected the old reference
  and denied its permit on the new reference.
- Each new editor retained 0 / 0 until explicit selection and fresh
  approval. A fresh workflow left 1 / 1 without changing the retired
  document. In a separate run the old verified reply arrived while the
  new save was pending. Only the replacement's own reply completed it.
- A real reload could not reuse the invitation. The test sampled the old DOM
  before reload and checked the fresh editor separately. This check
  covers in-memory drafts. It makes no claim about disk persistence.
- Trusted input replaced the pending title with `用户草稿` and kept
  zero saves. An unrelated same-name arrival made new lookups ambiguous.
  Changing its selection left the pinned workflow verified with one save.

After the [build steps](../../consumer/javascript/browser/README.md#pair-a-native-catalog-with-a-browser-editor),
repeat the focused cases from the repository root.

```sh
node --test --test-reporter=tap consumer/javascript/tests/directory-native.test.mjs
node --test --test-reporter=tap --test-name-pattern='native relay' consumer/javascript/browser/workflow/page-link.test.mjs
node --test --test-reporter=tap consumer/javascript/browser/directory/mixed.test.mjs
```

| Focused test pattern | Observed before the change | Verified afterwards |
| --- | --- | --- |
| `Rust catalog joins` | `invalid_executor` | The Rust binding publishes its read without invoking it. |
| `A to B to A` | No owner selection method | Each revision retires only the affected grant. |
| `native relay` | Zero paired ports reached the relay | Exactly the introduced document's port is bound. |
| `one directory pairs` | No directory editor launcher | The three applications verify one save. |
| `A to B to A at before` | The application finished before either test pause | The acceptance build can hold the actual edit or save request. |
| `cannot attach` | Uncaught `relay_unavailable` left pairing pending | The caller receives that error and the page port closes. |

The interruption controls exercised the existing grant and delivery
checks once the participants could connect. `sh scripts/check.sh browser-wasm`
passed 3 local server checks, 60 transport and workflow checks, 14 mixed
directory cases and the existing browser acceptance run. Three additional
runs of all 14 mixed cases passed without skips. The `browser-consumer`
group passed the five relay checks and the native browser runs.
`sh scripts/check.sh node-consumer` passed 812 Node Consumer tests,
including 3 native catalog cases. The offline Tauri plan also passed.
The `javascript` group passed 578 SDK and 115 Tauri frontend tests.
`sh scripts/check.sh consumer` passed 1,111 Rust checks and strict Clippy.
The default run omits the inventory expansion timing probe. This trial
did not run on Windows or Linux.

## 2026-12-21 — Directory task projection

On macOS 27.0.1 arm64 and Node 24.6.0, a working tree based on
`a2d47d8` corrected the [paired Consumer](../../consumer/javascript/agent/directory/participant.mjs).
The [expectations](../../fixtures/discovery/v1.json) are hand-written.
The VM, public SDK, task catalogs and frames are unchanged.

After [building the Node Consumer](../node-agent-host.md#build-and-run),
run the [focused suite](../../consumer/javascript/tests/directory-projection.test.mjs)
from the repository root. For one red/green pair use the corresponding
pattern below in place of the first one.

```sh
suite=consumer/javascript/tests/directory-projection.test.mjs
node --test --test-reporter=tap --test-name-pattern='directory preserves both' "$suite"
node --test --test-reporter=tap "$suite"
```

| Pattern | Failure observed before the corresponding change | Passing check |
| --- | --- | --- |
| `directory preserves both` | The published input list was empty. | Bind `title` and `content` by name even when supplied in reverse order. Reject missing and extra keys before dispatch. |
| `classifies article\|renaming a mixed` | Three reads appeared as writes. Renaming a write to `inspect` made it a read. | Use all admitted calls, including guarded writes. |
| `generated inventory` | The adapter required `describe()` from a task host. | Read the existing `discover()` result and use the host's verified `invoke()`. |
| `revoking a directory grant` | The initial inventory adapter returned cancellation while a reservation still committed. | Pass the stop to the active host. Before the first Effect, wait for it to drain and check zero reservations. |
| `refuses a scalar declaration` | Four malformed descriptions produced rows and missing parameters raised a generic type error. | Reject all five at admission and close the host. |

All 15 focused checks passed. With the [installed 0.5.0 worker and Bridge](0.5.0-macos-arm64.json)
the original adapter from `dea5b4e` failed the three article regression
cases and the updated adapter passed all 15. Both artifact digests
matched the inventory and all 81 installed Bridge files matched the archive.

| Task | Declared inputs | Access | VM Effects on success | Independently observed change |
| --- | --- | --- | ---: | --- |
| `read_title`, `read_content`, `check_article` | None | Read | 2, 2, 1 | None |
| `publish_article` | `title`, `content` | Write | 12 | Both values saved, one publication |
| `read_stock` | None | Read | 1 | None |
| `reserve_stock` | `item` | Write | 2 | One ticket, balance 9007199254740999 → 9007199254740998 |

A fault after publication left one publication and an unconfirmed outcome.
Revoking after inventory verification but before delivery kept one ticket
and withheld success. When both objects advertised `reserve_stock`, the
article read and inventory write kept distinct inputs and grants. An
unqualified lookup was ambiguous. A grant for one object could not
authorize the other.

In a separate Node JSPI check, one directory paired the Wasm article
with the generated stock host. A verified title became the item name.
Seven calls verified with 12, 2, 2, 1, 1, 2 and 1 Effects respectively,
retaining one publication and one reservation.

`sh scripts/check.sh node-consumer` passed, including 809 Consumer tests.
`sh scripts/check.sh javascript` passed 578 SDK and 115 Tauri frontend tests.
After allowing the local test server to listen on loopback,
`sh scripts/check.sh browser-wasm` passed 2 server and 58 transport and
Wasm checks. In offline Chrome 159.0.8154.112 the existing directory
retired five stale plans, ran 2, 2 and 10 Effects and saved once.
The [native process and browser page trial](../roadmap-0.6.0.md#2-use-one-live-directory-across-runtimes)
remains open. Windows and Linux were outside this run.

## 2026-12-21 — Directory projection and context

On macOS 27.0.1 arm64 with Node 24.6.0, the independent 0.5.0 installation
used the worker and packed Bridge from [`dea5b4e`](0.5.0-macos-arm64.json).
Both SHA-256 digests matched that inventory. All 81 installed package
files matched the archive. The two groups below passed 100 and 181 tests
respectively, with zero skips. The second uses the [native job authority](../host-delegation.md#compare-rust-and-node-executors).

```sh
node --test --test-reporter=tap --test-concurrency=1 \
  consumer/javascript/tests/directory*.test.mjs \
  consumer/javascript/tests/multi-input.test.mjs \
  consumer/javascript/tests/context-bound-tasks.test.mjs \
  consumer/javascript/tests/report-handoff.test.mjs
node --test --test-reporter=tap --test-concurrency=1 \
  consumer/javascript/tests/delegation-account.test.mjs \
  consumer/javascript/tests/delegation-proof.test.mjs \
  consumer/javascript/tests/delegation-native.test.mjs \
  consumer/javascript/tests/delegation-contract.test.mjs \
  consumer/javascript/tests/first-gui.test.mjs \
  consumer/javascript/tests/node-execution-reports.test.mjs \
  consumer/javascript/tests/registered-gui.test.mjs
```

**What the two suites missed.** A separate read-only comparison supplied
the [v3 article declarations](../../consumer/javascript/agent/multi-input-catalog.mjs)
to the [directory sample](../../consumer/javascript/agent/directory/participant.mjs).
It normally uses a fixed set of v2 tasks. Its adapter reads only
`inputName` and labels every task except `inspect` as a write.
No handler ran. Reproduce after [building the Node Consumer](../node-agent-host.md#build-and-run)
from the 0.5.0 source, starting at the repository root.

```sh
cd consumer/javascript
node --input-type=module <<'JS'
import { execFileSync } from "node:child_process";
import { prepareSemanticCatalog } from "@leselang/bridge";
import { createArticleCatalog } from "./agent/multi-input-catalog.mjs";
import { bindParticipant } from "./agent/directory/participant.mjs";
const base = execFileSync("../../target/lean/leselang-agent-worker", ["--describe"], { encoding: "utf8" });
const catalog = createArticleCatalog(base);
const { manifest } = await bindParticipant("editor", { describe: async () => catalog, close() {} });
const { operations, tasks } = JSON.parse(catalog).semantics;
const effects = new Map(operations.map(op => [op.operation, op.effect]));
for (const { id, inputNames } of prepareSemanticCatalog(catalog).tasks) {
  const calls = tasks.find(t => t.id === id).steps.filter(s => s.kind === "call");
  const row = manifest.objects[0].tasks.find(t => t.id === id);
  console.log(id, inputNames, [...new Set(calls.map(c => effects.get(c.operation)))], row);
}
JS
```

| Task | Admitted inputs and operation effects | Sample directory row |
| --- | --- | --- |
| `publish_article` | `title`, `content` with reads and writes | Empty input list, write |
| `read_title`, `read_content`, `check_article` | No inputs, reads only | Empty input list, write for all three |

**Same argument, different context.** A separate in-memory check used
the [three participants](../../fixtures/discovery/v1.json) and
[`prepareSave`](../../consumer/javascript/agent/directory/transfer.mjs).
The editor paused immediately before its synchronous write or immediately
after it, before returning success. During the pause the source owner
switched A → B → A, calling `changed("selection")` at each change.
The editor reference, grant and title `document-7` stayed the same.
The editor checked its cancellation signal before writing, then returned
the same reply in each case.

| Source change | Caller outcome | Retained writes, logging off / on |
| --- | --- | --- |
| None | Verified | 1 / 1 |
| Before write | Cancelled, dependency retired | 0 / 0 |
| After write | Cancelled, dependency retired | 1 / 1 |

Both interrupted calls flagged possible partial effects. With tracing on,
each recorded one `late_reply_discarded`. This check used in-memory
callbacks. The [mixed native and browser trial](../roadmap-0.6.0.md#2-use-one-live-directory-across-runtimes)
and the host-managed login trial remain open.

## 2026-12-20 — Native exit before startup delivery

Working tree on `a092a96`, macOS 27.0.1 arm64, Node 24.6.0 and the Rust
1.98.0 jobs authority. A concurrent recovery test occasionally lost
`job_store_exists` while refusing a second creation. The Rust child
had sent an error. The [launcher](../../consumer/javascript/agent/directory/process.mjs)
observed process exit first and replaced it with `participant_closed`.

The [focused tests](../../consumer/javascript/tests/delegation-native.test.mjs)
pause the real child's stdout until exit and inspect the frame that was
waiting. With the 0.4.9 launcher the error case failed. All three passed
with the fix. The original database bytes stayed identical, a buffered
`ready` could not publish a host and an already joined application's
grant was revoked before its pending snapshot drained. The launcher
preserves only a startup error during that interval.

After building the [Node Consumer and Rust authority](../host-delegation.md#compare-rust-and-node-executors)
run the focused checks from the repository root.

```sh
node --test --test-name-pattern='native authority exit' consumer/javascript/tests/delegation-native.test.mjs
node --test --test-name-pattern='independent recovery launchers' consumer/javascript/tests/delegation-cold-demo.test.mjs
```

The three controlled cases passed in 16 consecutive runs. Four repeats
of both concurrent-reader cases recovered one job without resubmission.
The contract, VM and job-store format are unchanged.

## 2026-12-20 — Batch observations and result sources

Development checkout based on `cc17aef`, macOS 27.0.1 arm64, Node 24.6.0
and a local Rust worker. The [two examples](../batch-evidence.md) use
[synthetic records](../../fixtures/application-operations/batch-evidence.json).
The application owns the decision and the records of work performed.
The worker, Bridge and verification predicates retain their existing
contracts.

### What the observation established

A downstream report from Kyuubiki daji 3.9.9 described a control that
combined current progress with a selection captured earlier. The same
`12/12` could precede either a positive or a negative finding. The
standalone probe supplied with the report reproduced all four outcomes
twice here using the local `agent_worker` example. Each read took two
Effects. The missing, negative and positive observations verified. A
switch from B to C between the worker reply and verification returned
`after_observation_mismatch`. The downstream application and solver
runs belong to that report and were not rerun here.

The downstream adapter changed during review. The report identified
`leselang-load-cases.ts` by SHA-256 prefix `d92fba960fff`. A later
source inspection (`ed6cf94b3bc9`) found one state read and a
`report_not_ready` error for a completed design without a selection.
The independent test exercises that refusal separately from a verified
incomplete value. Both leave the decision open.

The [registered reader](../../consumer/javascript/agent/batch-observation.mjs)
added an independent input version, visit lifetime and explicit refresh.
One submission left one successful job. Two verified read-only sessions
returned `unknown` for a missing selection and then `feasible` with D2.
Explicit negative, conflicting and withheld reports remained distinct.
An older visit, newer read, changed input, cancelled read or departure
could not publish a delayed answer. The application chose when to read.

### Which requests contributed

The [directory reader](../../consumer/javascript/agent/result-sources.mjs)
used only `reports.read`. Requests A, B and C contributed 2, 2 and 8
unique jobs. Reordering the rows preserved that result. The small records
fit one page. Wider Unicode records required three. Duplicates across
pages, missing IDs, reassigned sources, a different input version and
unexpected jobs all withheld counts. Replacement under the same ID,
revocation and cancellation also stopped publication, including retirement
between final page verification and delivery.

A separate local sweep held the input fixture at 12 rows. All 12 cyclic
orders passed. Every one of the 192 altered inputs withheld counts.
For each position, the sweep removed its job ID, changed its input version
or replaced it with each of the other 11 rows, one change at a time.
It also swapped just the owner labels for each of the 36 unordered pairs
from different requests. A second sweep gave each job its own request
and added 1,200 copies of `试` per row. The reader accepted 1, 12 and 64
jobs in 1, 12 and 64 pages respectively. These extra probes are separate
from the regression totals below.

### Reproduction and regression checks

The first focused runs exposed a verified report without a separate
decision, a stale read rendered after a switch and a duplicate job
accepted with unchanged counts. The initial one-page reader also missed
later rows. Two delivery checks then caught counts escaping after the
final grant or snapshot retired. Cancellation during directory verification
surfaced as `unverified_directory` until the reader checked the signal
before classifying the verification result. The same cases passed after
the changes. With the [Node prerequisites](../node-agent-host.md#build-and-run),
run from the repository root.

```sh
node consumer/javascript/agent/batch-observation.mjs
node consumer/javascript/agent/result-sources.mjs
node --test consumer/javascript/tests/batch-evidence.test.mjs \
  consumer/javascript/tests/result-sources.test.mjs consumer/javascript/tests/report-directory.test.mjs
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
```

All 30 focused tests passed. A separate temporary Consumer installed
the 0.4.8 tarball offline and used the matching worker after checking
both SHA-256 values against the [release inventory](0.4.8-macos-arm64.json).
It passed 73 tests across the three focused files, report handoff, paging,
page batching, receipt jobs, verification and guarded jobs. These were
development examples running on the released interfaces. The JavaScript
group passed 578 SDK and 115 frontend tests. The final Node Consumer
run passed 791 main tests, 23 and 51 tooling checks, both Rust launcher
test selections and offline plan generation.

## 2026-12-20 — Account pairing and late delivery

Development checkout based on `cc17aef`, macOS arm64, Node 24.6.0 and
Rust 1.98.0. The [account trial](../account-pairing.md) used a separate
local supervisor with randomly generated issuer and subject identifiers.
Neither launcher selected an account from the reservation or job. A
JavaScript reader used the same [transitions](../../fixtures/discovery/delegation-account-v1.json)
with Rust and Node executors.

### Results at the delivery boundary

| Interruption | What D received | Independent check |
| --- | --- | --- |
| Another subject or the same subject from another issuer | `restart_not_eligible` | No query Effect. Changing the saved subject failed B's evidence check. |
| Account changes during handle creation or assignment, then changes back | `restart_not_eligible` | No live grant or readable old handle. |
| After lookup, goal read or receipt observation | `cancelled` with `account_changed` | B had performed 1, 2 or 3 reads. The old caller settled before B resumed. A new call on the occupied pipe returned `busy`. |
| After verification, before delivery | The same cancellation, without a receipt, observation or proof | D cleared both buffered and later replies on its own pipe. Signing in again, including with the same identity, required a fresh assignment and grant. |
| Two logins with distinct jobs for the same target | The second login read only its own receipt while the first reply drained | The two original receipts remained distinct. Two jobs and two documents remained. Recovery submitted zero jobs. |
| Identity source disconnected before delivery | The launcher failed without publishing a result | The reservation and database were byte-identical. A new eligible reader recovered the original receipt. |

D's read cancellation reported `possiblePartialEffects: false`. A's lost
submission reply still allowed partial effects. D's old handle returned
`not_found` with a fresh permit and its old permit yielded
`permission_denied` on a fresh handle. The registered editor also cleared
a cached selection and withheld a pending lookup and preview. Other
applications' approvals remained live. The directory log omitted the
account identifiers, handles, receipt, inputs, result and private path.

### Focused account checks

After the [build steps](../host-delegation.md#compare-rust-and-node-executors)
the following commands cover the focused assertions.

```sh
node --test --test-name-pattern='account restart pins|account pairing schema' consumer/javascript/tests/delegation-contract.test.mjs
cargo test --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean account_restart
node --test consumer/javascript/tests/directory-account.test.mjs
node --test --test-name-pattern='a new account cannot reuse|pending account read|buffered receipt|delayed keep acknowledgement|Node executor checks' consumer/javascript/tests/delegation-account.test.mjs
node --test --test-name-pattern='account switching retires' consumer/javascript/tests/directory-process.test.mjs
node --test --test-name-pattern='account switch with separate owners|the account supervisor' consumer/javascript/tests/delegation-cold-demo.test.mjs
node --test consumer/javascript/tests/delegation-account.test.mjs consumer/javascript/tests/installed-jobs.test.mjs
node consumer/javascript/agent/delegation-cold-demo.mjs --account-switch
```

Both decoders initially rejected the new record. After adding the login
source, a new grant alone could still read the old account's receipt in
both implementations. Pending reads waited for the held process, the
reader could still emit a verified payload, and a delayed keep could
return an expired handle. The Node authority also accepted a mismatched
independent subject. The editor could publish a stale `located` reply.
A second sign-in from a retirement callback could create a temporary
grant, and an unexpected request on the supervisor pipe could leave its
completion pending. Each focused failure passed after the corresponding
fix. Ajv 8.17.1 in strict Draft 2020-12 mode accepted 8 additional valid
samples and rejected 68 additional invalid or cross-version samples.

### Account pairing regression scope

* The directory, delegation, receipt and page-link group passed 451 tests
  locally and 451 in a temporary Consumer. That installation used the
  [0.4.8 Bridge and standalone worker](0.4.8-macos-arm64.json) after
  checking both digests, plus the development Rust executor.
* The installed trial covered all eight [business cases](../../fixtures/discovery/delegation-v2.json)
  under both proof rules with each of four Rust and Node writer and
  recovery pairs. All 64 reports agreed across executors for a given case
  and rule. Each withheld the earlier result, kept the exact job evidence
  and submitted zero jobs during recovery. A separate installation with
  only the native executable passed 23 applicable checks and ten more
  rounds of 12 interruption checks.
* `sh scripts/check.sh consumer` passed 1,110 Rust tests, with one
  build-time inventory probe intentionally ignored. `javascript` passed
  578 SDK and 115 Tauri checks. `node-consumer` passed 769 main tests and
  both tooling groups (23 and 51). The six `operation-evidence` cases
  agreed across Rust, Node and C#. The `browser-wasm` and
  `browser-consumer` regressions passed on Chrome 159.0.8154.112.

The account switch was local to the Node owner and JS reader. Browser
and C# runs checked existing behavior. This trial used simulated logins
and private SQLite storage. It did not exercise a production account
provider, remote authentication or loss of power.

## 2026-12-20 — Goal and per-request recovery

Development checkout based on `cc17aef`, macOS arm64, Rust 1.98.0 and
Node 24.6.0. The [recovery rule](../recovery-proof.md) was selected
before the write. The [matrix](../../consumer/javascript/tests/delegation-proof.test.mjs)
ran all eight [cases](../../fixtures/discovery/delegation-v2.json) with
both rules and all four Rust and Node writer and replacement combinations.
All 64 passed. The independent reader D always ran in JavaScript.

The launcher interrupted A before B dispatched the write or after its
commit and before the Effect reply. A saw `unconfirmed` with possible
partial effects. Where indicated, a separately paired X used a new intent
and grant to submit through the same VM host. B was killed. A new owner
opened the store read-only and paired D again. The original grant was
refused. A new read grant allowed two identical reports.

| Case | A's request | Goal rule | Per-request rule | Submit calls A / X | Jobs / documents | Reads per query |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Reply lost after commit | `succeeded` | `goal_met` | `request_succeeded` | 1 / 0 | 1 / 1 | 3 |
| X published the requested edition | `unknown` | `goal_met` | `unresolved` | 0 / 1 | 1 / 1 | 2 |
| X published after A's validation failed | `failed` | `goal_met` | `request_failed` | 1 / 1 | 2 / 1 | 3 |
| Both published the same edition | `succeeded` | `goal_met` | `request_succeeded` | 1 / 1 | 2 / 2 | 3 |
| X replaced A's edition | `succeeded` | `goal_not_met` | `request_succeeded` | 1 / 1 | 2 / 2 | 3 |
| X published in another environment | `unknown` | `unresolved` | `unresolved` | 0 / 1 | 1 / 1 | 2 |
| X published another target | `unknown` | `unresolved` | `unresolved` | 0 / 1 | 1 / 1 | 2 |
| Reservation only | `unknown` | `unresolved` | `unresolved` | 0 / 0 | 0 / 0 | 2 |

Each recovered endpoint recorded **zero submit calls**. A separate
SQLite connection checked job and document identity, result, current
edition and revision. D never received X's receipt. Identical results
kept distinct receipts. The database remained byte-identical across both
queries. Without a goal, a per-request query of a committed job used only
two read Effects. The call log matched the session counts and omitted
the private identifiers, target, edition, result and proof conclusion.

### Focused proof checks

```sh
node --test --test-name-pattern='v2 fixes|v2 schemas' consumer/javascript/tests/delegation-contract.test.mjs
cargo test --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean recovery_proof
cargo build --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean
node --test --test-name-pattern='proof selection|live edition|between authorization|reconcile |cross-reopen ' consumer/javascript/tests/delegation-proof.test.mjs
node --test --test-name-pattern='withholds mismatched|revocation after the goal|already assigned proof|replacement edition' consumer/javascript/tests/delegation-proof.test.mjs
node --test consumer/javascript/tests/delegation-cold-demo.test.mjs consumer/javascript/tests/installed-jobs.test.mjs
```

Initially JavaScript raised `invalid_delegation` and Rust could not
decode v2. The first reports omitted the goal read and proof. The Rust
decoder also accepted an object in place of a basis string. A write
could succeed after the stored environment changed. Node could replace a live
assignment after its stored rule changed. A verified envelope could pass
D with a missing proof or a result for the replacement edition. Each
focused check passed with the same assertions after its fix. Strict
Draft 2020-12 validation with Ajv 8.17.1 accepted 52 valid samples and
rejected 63 invalid samples across the schemas.

Rolling back the current-edition update rolled back both job and
document. Changing the edition away and back between observation and
publication invalidated the older revision. Revocation after the goal
read stopped the third Effect. Revocation while a verified report was
waiting in D withheld it even after fresh approval. Missing storage and
contradictory evidence never supplied a successful result.

The [installed client](../../consumer/javascript/tests/installed-jobs.test.mjs)
ran all 16 proof trials and three v1 cases in a temporary app without
a standalone worker, GUI host or Node executor. Each launched a new
owner after all original processes exited. In a separate check, 407
delegation, directory, receipt and page-link tests passed both locally
and in a temporary Consumer using the [0.4.8 Bridge and worker](0.4.8-macos-arm64.json)
after checking both SHA-256 digests. The native B came from this
development checkout. These checks cover local process loss, fixture
pairing and private SQLite storage. They make no claim about external
effects, production identity or power loss.

### Recovery regression scope

With only the native B executable in the temporary Consumer, 38 applicable
checks passed. Ten further rounds of 17 interruption and proof checks
passed with fresh processes and stores each time. The concurrent
Rust-and-Node reader test requires the standalone worker and ran in the
full 407-test group.

| Local check | Result |
| --- | --- |
| `sh scripts/check.sh consumer` | 1,109 passed including 6 native job checks. The separate inventory build-time benchmark was ignored. Formatting and Clippy passed. |
| `sh scripts/check.sh javascript` | 578 SDK and 115 Tauri frontend tests passed. |
| `sh scripts/check.sh node-consumer` | 725 Consumer tests passed with zero skips. The carrier, qualification, Rust-launched application and offline plan checks also passed. |
| `sh scripts/check.sh operation-evidence` | All six existing Rust, Node and C# cases agreed. The new recovery matrix covers Rust and Node only. |
| `sh scripts/check.sh browser-consumer` | Five relay tests and both Chrome 159 workflows passed. The guarded draft stayed at `37 N` and a failed job displayed no previous result. |
| `docs`, `versions`, `tensor` | Local links, 14 version checks, 113 tensor cells and 16 planning tool tests passed. The release registration also passed `node scripts/check-version.mjs --history`. |

## 2026-12-20 — Cross-language job recovery

Development checkout based on `cc17aef`, macOS arm64, Node 24.6.0 and
Rust 1.98.0. The [standalone Rust application](../../consumer/rust-jobs/)
embedded the VM and operated its own SQLite connection. The original
Node implementation used the 0.4.8 worker. Both executed the same
[Lese programs](../../fixtures/application-operations/receipt-jobs.json).
A and D were separate JavaScript processes. The owner paired them and
kept the live grants. The [guide](../host-delegation.md#compare-rust-and-node-executors)
includes the build commands.

The [restart harness](../../consumer/javascript/tests/delegation-cold-demo.test.mjs)
ran each row with Rust → Rust, Rust → Node, Node → Rust and Node → Node
for the writer and the replacement read-only executor. It killed B at
the named barrier, waited for the original launcher and its participants
to exit and started a new launcher. All 12 cases agreed.

| Interruption | D's observation on both reads | Jobs | Documents | Read Effects | Recovery submissions |
| --- | --- | ---: | ---: | ---: | ---: |
| After document commit, before the first Effect reply | `succeeded`, original receipt, `validated-document-7` | 1 | 1 | 4 | 0 |
| After empty-input rejection, before the reply | `failed`, own receipt, null result | 1 | 0 | 4 | 0 |
| After reservation, before dispatch | `unknown`, null receipt and result | 0 | 0 | 2 | 0 |

The interrupted call returned `cancelled` with `host_left` and possible
partial effects in all three rows. A new D initially got
`permission_denied`. A fresh read grant enabled a verified query.
Submitting again on the reopened endpoint gave `unknown_task`. A separate
connection compared the intent, receipt, status, result and document
contents with D's report and the fixture. Both files stayed byte-identical.
One Node and one Rust reader could also query the same store concurrently.
Neither writer could recreate it.

The [shared tests](../../consumer/javascript/agent/delegation/authority-tests.mjs)
ran 66 cases per executor across the [queue](../../fixtures/discovery/delegation-v1.json),
[executor restart](../../fixtures/discovery/delegation-restart-v1.json) and
[full restart](../../fixtures/discovery/delegation-cold-v1.json). They
covered revocation on either side of the write, transaction rollback,
conflicting evidence, an old success followed by a failed job, a second
crash during lookup and revocation on the last delivery hop. A complete
4,096-byte observation including escaped and multibyte text survived
restart. One extra byte left zero jobs and zero documents.

### Focused checks and observed failures

```sh
node --test --test-name-pattern='advertises|unsupported executor|one submit Effect|dispatch boundary|retires the Rust pipe|outbound-only' consumer/javascript/tests/delegation-native.test.mjs
node --test --test-name-pattern='rust /' consumer/javascript/tests/delegation.test.mjs consumer/javascript/tests/delegation-restart.test.mjs consumer/javascript/tests/delegation-cold.test.mjs
node --test --test-name-pattern='paired outbound client' consumer/javascript/tests/directory.test.mjs
cargo test --manifest-path consumer/rust-jobs/Cargo.toml --locked --offline --target-dir target --profile lean
node --test consumer/javascript/tests/installed-jobs.test.mjs
```

Initially the launcher ignored the executor choice. The native process
then lacked the dispatch approval exchange, the restart reader and the
successor record. Before the restart changes 26 of 30 executor restart
cases and all 13 full restart cases failed. The first queued queries
also lacked the two VM completion records. The checks passed after
adding the corresponding native paths. The native decoder tests caught
positional records, duplicate task argument names and one extra byte
at the 32 KiB frame boundary. Wrong call IDs, unrelated operations and
oversized approvals left the pipe usable. All three now end the exchange
without dispatch.

An external installation without the standalone worker initially failed
all 72 selected checks with `node_worker_spawn_failed`. A and D tried to
register GUI tasks they never used. With [outbound pairing](../host-directory.md#authority-and-retirement)
all 72 passed, including 65 shared cases. The remaining shared case
explicitly checks the Node worker catalog. A separate Rust test checks
the embedded read-only catalog even with an extra submit grant. The
[minimal installed Consumer](../../consumer/javascript/tests/installed-jobs.test.mjs)
initially failed to import `worker.mjs`. Loading GUI adapters only for
participants that offer GUI tasks let all three cases run with just the
packed SDK, client modules, fixtures and one native executable.

The same 301 delegation, directory, receipt and page-link checks passed
in the checkout and a temporary external Consumer with zero skips. The
external run checked the 0.4.8 Bridge archive and worker against the
[release inventory](0.4.8-macos-arm64.json) and added a locally built
Release job executor from the development checkout.

The `consumer` group passed, including four native executor tests and
strict Clippy. The inventory build-time probe remained opt-in. The
`javascript` group passed 578 SDK and 115 frontend tests. The
`node-consumer` group passed 619 application tests. All six existing
`operation-evidence` cases agreed across Rust, Node and C#. Those six
exercise a separate fixture. The `browser-wasm` checks also passed for
the shared directory in headless Chrome.

The interruption subset covered launcher exit at commit, independent
concurrent reads, a second executor crash, retirement during assignment
and revocation during dispatch and delivery. One run overlapped a clean
SDK rebuild and lost `dist/index.js` during startup. After the build
finished, ten consecutive rounds passed all 27 cases each (270 of 270,
zero skips). The interrupted run is excluded from this total.

The experiment assumes trusted local storage and uses a fixed test subject.
It covers process exit, including a launcher killed at commit. It leaves
account authentication, power-loss durability and deduplication of effects
outside the local SQLite transaction to the application.

## 2026-12-20 — Recovery after all participants exit

Development checkout based on `cc17aef`, macOS arm64, Node 24.6.0,
experimental `node:sqlite` and the Rust 1.98.0 worker (0.4.8, protocol v4).
The [cold restart demo](../../consumer/javascript/agent/delegation-cold-demo.mjs)
ran two separate launcher processes. The first reserved a reader before
granting submission, killed the executor at a controlled barrier, closed
the other participants and exited. The second received only the private
directory path and paired fresh processes. The [fixture identity](../../fixtures/discovery/delegation-cold-v1.json)
stands in for the owner's authentication step.

| Barrier | Job observed twice | Jobs | Documents | Read Effects | New submissions |
| --- | --- | ---: | ---: | ---: | ---: |
| Commit, before the Effect reply | `succeeded` with the original receipt | 1 | 1 | 4 | 0 |
| Commit of the empty-input rejection | `failed` with its own receipt and no result | 1 | 0 | 4 | 0 |
| Reservation, before execution | `unknown` with no receipt or result | 0 | 0 | 2 | 0 |

In all rows A received `cancelled` with possible partial effects. The
new reader initially got `permission_denied`. Only a new approval enabled
observation. A submit attempt on the new endpoint returned `unknown_task`.
The harness separately checked the job and document counts, and compared
the SQLite file and saved record byte for byte before and after recovery.

The [launcher tests](../../consumer/javascript/tests/delegation-cold-demo.test.mjs)
also killed the launcher itself at the commit barrier and ran two independent
readers concurrently against a closed store. Both readers found the same
receipt. Reopening the same directory for submission gave `job_store_exists`.
Swapping notes between a successful and a failed job stopped lookup. A
live writer kept another launcher out even after leaving the directory.
The [process tests](../../consumer/javascript/tests/delegation-cold.test.mjs)
crossed two intents, changed stored evidence after observation, revoked
a verified result before delivery and killed a second executor during
lookup. No old approval released a result.

```sh
node --test --test-name-pattern='full reader' consumer/javascript/tests/delegation-cold.test.mjs
node --test --test-name-pattern='damaged' consumer/javascript/tests/delegation-cold-demo.test.mjs
node --test consumer/javascript/tests/delegation-cold*.test.mjs
```

Initially a reader with 64 occupied slots reported `recovery_capacity`
but the executor still returned a verified observation and two read Effects
on a direct query. Reserving the reader slot first left the route unbound
with zero reads. A malformed note also appeared in JSON error diagnostics.
The bounded reader now reports only `invalid_restart_record`. Both focused
checks passed. All 20 cold restart tests passed ten consecutive rounds
(200 of 200). An external copy of the development Consumer passed 145
delegation, directory, job and page-link tests. It used an offline install
of the 0.4.8 SDK archive and the Release worker, both checked against the
[registered inventory](0.4.8-macos-arm64.json). The new launcher code
belongs to the development Consumer. The `javascript` group passed
578 SDK and 115 Tauri frontend tests. `node-consumer` passed 462
application tests. The six
existing `operation-evidence` cases matched across Rust, Node and C#.

Only the Node application implemented the new recovery route. The
[contract](../host-delegation.md#recover-after-all-participants-exit)
assumes trusted local storage. The trial covers process loss on one
machine. It leaves power loss, identity verification and recovery of
external side effects outside its scope.

## 2026-12-20 — Recovery after executor restart

Development checkout based on `dd6eeb0`, macOS arm64, Node 24.6.0 with
`node:sqlite` and the real Rust 1.98.0 worker (protocol v4). The
[restart demo](../../consumer/javascript/agent/delegation-restart-demo.mjs)
ran A, B and D on private IPC pipes. It killed B at a controlled barrier,
closed A and started a new read-only B over the same application database.
D and the launcher remained alive. The [guide](../host-delegation.md#recover-after-an-executor-restart)
describes how D rebinds the original intent and obtains a new grant.

| Interruption or fault | Caller and reader | Application evidence |
| --- | --- | --- |
| B killed immediately after commit, before the first Effect reply | A received `cancelled / host_left` with possible partial effects. D read `succeeded` and `validated-document-7` twice. | One submit, one job, one document. The receipt matched an independent SQL read. |
| A exited first at the same barrier, then B was killed | A's call remained `unconfirmed`. Its write grant ended first. D's old read grant ended when B exited. | D verified the same successful job after fresh approval. The stored rows did not change. |
| B killed after the VM accepted the Effect but before the IPC reply | The original address was stale. On the new address the old read and write permits were denied. | Two fresh queries used four read Effects and zero submissions. The database bytes were unchanged. |
| B killed after recording an empty document's failure | D verified `failed` with a receipt and a null result. | One job, zero documents. A different intent's success stayed separate. |
| B killed before submit or document insert rolled back | D verified `unknown` without a receipt or result. | One reservation, zero jobs and zero documents. No write on restart. |
| Mismatched binding, changed receipt, missing document or changed result | Rebinding or verification failed with `evidence_mismatch`. | No successful observation or repair write. A missing table at startup prevented registration. |
| Original directory entry retired while B remained alive | `authority_live` until actual process exit. | The original job and document survived. |
| Read revoked between lookup and observation | No result. A new query required a new grant. | One read Effect before cancellation, two more for the new query. |
| Replacement killed after verification, before publication by D | A later grant let D query a second replacement. The held reply was still cancelled. | One original job, zero replacement submissions. |

The [fixture](../../fixtures/discovery/delegation-restart-v1.json),
[process tests](../../consumer/javascript/tests/delegation-restart.test.mjs)
and [CLI checks](../../consumer/javascript/tests/delegation-restart-demo.test.mjs)
compare the outcome, submit handler entries, receipt identity and retained
business rows. Reads cannot invoke `submit` through the new directory
entry, the VM catalog or the store. This covers process death and a trusted
local transaction. It does not establish recovery after loss of D or the
launcher, power failure, store rollback or an external side effect.

### Reproduce executor restart

```sh
node --test --test-name-pattern='killing B' consumer/javascript/tests/delegation-restart.test.mjs
node --test consumer/javascript/tests/delegation-restart*.test.mjs
node consumer/javascript/agent/delegation-restart-demo.mjs
sh scripts/check.sh node-consumer
```

The first test failed with `unable to open database file` after the
in-memory executor died. Later failures included a verified result with
a missing business row, an accessible write method on the reader and a
replacement accepted before process exit. The corrected restart suite
passed 33 tests. Eleven timing cases passed ten consecutive rounds (110 of
110). The combined delegation, directory, job and page-link suite passed
124 tests. The Node application suite passed 441 tests. The JavaScript
SDK and Tauri frontend passed 578 and 115 respectively. The six existing
`operation-evidence` cases agreed across Rust, Node and C#. The new
restart cases ran on the Node applications only.

## 2026-12-20 — Delegated job recovery

Development checkout based on `dd6eeb0`, macOS arm64, Rust 1.98.0,
Node 24.6.0 and the local 0.4.7 worker using protocol v4. The
[query-only delegation prototype](../host-delegation.md) used three
independent Node application processes on private pipes. A submitted
through B. D kept the route before the write and obtained its own read
grant after A exited. B's job service and the pairing process stayed live.
The harness controlled job completion. No installed applications or
external jobs participated.

| Controlled interruption | Delivered evidence | State retained by B |
| --- | --- | --- |
| Kill A after submission and before returning the receipt | A's call was unconfirmed. D read `queued`, then `succeeded` twice for the same receipt. | One submit handler entry, one job, six verified read Effects. |
| Close A before B starts submission | D verified `unknown` with neither receipt nor result. | Zero submissions, zero jobs, one verified lookup. |
| B records a failure | D verified `failed` with a null result. A prior success on a different object remained separate. | One submission per intent. No replay. |
| Revoke after the lookup or after observation | No snapshot reached the reader. A fresh grant could query after the old request drained. | One job and respectively one or two completed read Effects before the stop. |
| Revoke between directory verification and forwarding or final publication | The next boundary withheld the verified payload. | One job, two completed read Effects. |
| Wrong caller, altered reader, copied grant label, stale visit or replacement process | No new job and no redirected result. | A replacement B started empty. |

The [shared fixture](../../fixtures/discovery/delegation-v1.json) and
[process tests](../../consumer/javascript/tests/delegation.test.mjs)
compare callback entries with distinct stored jobs. The separate
[CLI test](../../consumer/javascript/tests/delegation-demo.test.mjs)
queried twice in the successful run. With tracing disabled and enabled
the reports matched byte for byte.

### Reproduce delegated recovery

```sh
node --test consumer/javascript/tests/delegation*.test.mjs
node consumer/javascript/agent/delegation-demo.mjs --trace
sh scripts/check.sh node-consumer
```

The first focused run stopped at `unknown_application`. Later red cases
showed one real submission with a mismatched recovery copy, a verified
snapshot still published after revocation, and an object coerced into a
valid string by IPC. The corrected paths rejected the mismatched copy
and non-string input before dispatch and withheld the revoked snapshot.
All 25 focused tests passed. The combined run with directory, job and page
link tests passed 91. Nine cases covering exits, concurrent intents and
revocation passed ten consecutive runs (90 of 90). The Node application
suite passed 408 tests. The JavaScript SDK and Tauri frontend passed 578
and 115 tests. The six existing `operation-evidence` cases still agreed
across Rust, Node and C#.

The shared directory also passed `browser-wasm` (2 launcher and 58
transport and grant tests, then live Chrome) and `browser-consumer`
(5 relay tests and both live runs) on Chrome 159.0.8154.112. Those
checks covered existing browser workflows. Delegation was tested on Node.
The trial makes no durability claim across loss of the authority's store.

## 2026-12-20 — Cross-host call logging

Development checkout based on `dd6eeb0` on macOS arm64, Node 24.6.0,
Rust 1.98.0, registered worker v4 and offline Chrome 159.0.8154.112.
The [directory subscription](../host-directory.md#trace-calls-and-grants)
linked existing session records to live application calls. The experiment
used private pipes and opaque-origin documents. The launcher held the local
permissions. It used no external identity system or durable audit store.

| Case | Observation |
| --- | --- |
| Same workflow on Node and Wasm | Three calls under one root produced 14 accepted Effects. Each mode with debug tracing produced 62 VM records. The [common check](../../consumer/javascript/agent/directory/check-trace.mjs) matched the four phases of every Effect by session and call. The editor saved `document-7` once. |
| Restarted IPC caller | Two editor instances read the same catalog context using different grants. Neither could use the launcher's grant. Both left the draft unchanged. |
| Nested in-memory calls | B could not reuse A's permission to invoke C. B used its own grant. A exited while C was working. The original delivery was cancelled, the child verified and its parent's late response was discarded. |
| Interrupted real editor | A snapshot taken before interruption showed one save. Revocation yielded a discarded late reply. Forced exit yielded no reply. Neither produced verified delivery. The logged grant label could not write into the fresh editor, which retained zero saves. |
| Browser on and off | Both runs stopped five stale routes at zero steps. The trace distinguished two missing approvals before dispatch. Clearing the view retained the manual title and one prior save. |
| Bounds | 2,048 refused calls in one burst produced 255 rows and one marker reporting 3,841 omitted records. A subsequent authorized write succeeded once. A separate oversized VM stream ended with a truncation marker in the 64th slot. |

The [fixture](../../fixtures/discovery/call-log-v1.json) describes expected
observations. The [process tests](../../consumer/javascript/tests/directory-log-process.test.mjs)
and [browser check](../../consumer/javascript/browser/directory/acceptance.mjs)
also inspect the applications independently. These records cannot issue
grants, decide a business result or recover a lost job.

### Reproduce tracing

Use the Node and browser prerequisites in the directory record below.

```sh
node --test consumer/javascript/tests/directory*.test.mjs consumer/javascript/browser/workflow/page-link.test.mjs
node consumer/javascript/agent/directory-demo.mjs --trace
node benchmarks/directory-log.mjs --warmup 0 --samples 6
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
sh scripts/check.sh browser-wasm
sh scripts/check.sh browser-consumer
```

Focused failures started with no observed calls, zero workflow roots and
zero of ten required VM events for the first read. The old planner accepted
a mismatched grant wrapper. A page initially honored a logging request
without its own opt-in. Forced exit was also reported as a late reply.
The revised assertions distinguish all of these cases. All 60 focused
tests passed. The SDK and frontend suites passed 578 and 115 tests, the
Node application suite passed 383, and the Wasm group passed 2 native
launcher and 58 transport and grant tests followed by the Chrome checks.
The browser Consumer passed five relay tests and both live runs.
The [benchmark](../../benchmarks/session-log.md#three-application-directory)
separately compared three subscriptions with 90 timed workflows each.

## 2026-12-20 — Dynamic host discovery

Development checkout based on `dd6eeb0` on macOS arm64 with Rust 1.98.0,
Node 24.6.0, registered worker v4 and Chrome 159.0.8154.112. The
[host directory](../host-directory.md) paired known participant processes
or sandboxed documents. The [shared cases](../../fixtures/discovery/v1.json)
describe three roles. Only the example caller knows the order of tasks.
The launcher chose the programs and held the local grants. This trial used
no external applications, OS discovery, model services or durable storage.

| Run | Observed outcome |
| --- | --- |
| Three local processes | Service joined last. Restarting the selected editor cancelled the pinned route at zero steps. The old address failed as `stale_reference` and a fresh address with the old grant failed as `permission_denied`. Fresh approval saved `document-7` once. The selection, status and save used 2, 2 and 10 Effects. |
| Twelve local processes | Ten editors shared the same host and object labels. Nine retained zero saves. Only the explicitly selected replacement saved once. The change feed showed service join, editor exit and editor join. |
| Editor-initiated preview | The editor process found the catalog and requested a read through its private pipe. The launcher's grant was refused. Its own grant allowed a two-Effect read. Restarting either peer prevented reuse. A second catalog made a fresh lookup ambiguous. No edits or saves. |
| Interrupted write | Departure before input, before save or after save retained respectively 0 edits / 0 saves, 1 / 0 and 1 / 1 in the old process. Replacements stayed empty. A forced exit after an observed save yielded no verified response and no repeat on the surviving peer. |
| Offline browser | Two initial documents grew to three, then four. One verified save reached the actual DOM. Revocation followed by renewed approval, restart, selection change and return, frame reload and manual input each stopped a plan at zero steps. The editor retained `保留手写草稿` and the previously confirmed save. |
| Synthetic directory | 2,048 registrations paged without omissions. A separate 128 × 16 object case selected one exact match and kept it live through 125 unrelated exits. A gap exceeding the 256-transition history required resynchronization. These counts measure directory behavior only. |

The [process tests](../../consumer/javascript/tests/directory-process.test.mjs)
use application-owned snapshots. The [browser check](../../consumer/javascript/browser/directory/acceptance.mjs)
inspects the DOM in isolated frames while offline. The trial covers interactive
membership and scoped authority. It makes no claim about persistence, mixed
native/browser membership or independent handoff v1 evidence.

### Reproduce the checks

After the [Node build](../node-agent-host.md#build-and-run) and the
[browser prerequisites](../../consumer/javascript/browser/README.md#open-the-standalone-file-offline),
run from the repository root.

```sh
node --test consumer/javascript/tests/directory.test.mjs consumer/javascript/tests/directory-process.test.mjs consumer/javascript/browser/workflow/page-link.test.mjs
node consumer/javascript/agent/directory-demo.mjs
node consumer/javascript/agent/directory-demo.mjs --editors 10
sh scripts/check.sh javascript
sh scripts/check.sh node-consumer
sh scripts/check.sh browser-wasm
sh scripts/check.sh browser-consumer
```

The first focused runs lacked the directory and process adapter. Later
failures included an absent change checkpoint and no editor-initiated
lookup. Revoking during a paused save allowed a new read to return
`verified` before the callback drained. The corrected test waits for the worker
request to settle and expects `busy` until release. A closing frame
left two pairing listeners attached and changing the selected peer twice
allowed an old browser plan to return `verified`. The same assertions now
require zero listeners and zero steps respectively.

All 39 focused tests passed. The JavaScript and frontend groups passed 578
and 115 tests. The Node application suite passed 364. The Wasm group passed
2 native launcher tests and 56 transport and grant tests, followed by the
offline and loopback Chrome checks. The browser Consumer passed its five
relay tests and both live Chrome runs.

## 2026-12-13 — Native Rust queue and TypeScript editor

Development checkout after `c9fa77e` on macOS arm64, Rust 1.98.0,
Node 24.6.0 and Chrome 158.0.8127.108. The [native queue](../../consumer/examples/ticket_endpoint/main.rs)
ran its generated task in process. A trusted Node launcher paired its private
pipe with one [TypeScript document](../../consumer/javascript/browser/native/draft.mts)
over IPv4 loopback. The editor used its own Wasm compiler and VM. This trial
used a headless queue with an in-memory display, a real browser editor and
a fixed two-task route. It required no model service or native desktop window.

The [browser check](../../consumer/javascript/browser/native/acceptance.mjs)
started each row fresh. It counted actual input events and save clicks in an
isolated browser world, checked the saved title and acknowledgement, and read
the Rust state independently over the launcher's private pipe. Scripted clicks
could not grant the task. The six shared interruptions use the same
[fixture](../../fixtures/handoff/v1.json) as the two-tab run below.

| Scenario | Calls | Saves | Observation |
| --- | ---: | ---: | --- |
| Authorized once | 1 | 1 | Verified `A001`. Native queue used 2 Effects, editor used 10. |
| Edit and undo before delivery | 1 | 0 | Failed. Both input events were manual. |
| Substituted source object | 1 | 0 | Failed. No editor input. |
| Missing envelope | 1 | 0 | Failed. The source discarded the offer. |
| Manual call before delivery | 2 | 0 | Failed. The display retained `A002`. |
| Source revoked before claim | 1 | 0 | Cancelled. No editor input. |
| Editor revoked after save | 1 | 1 | Cancelled. The saved title and confirmed local receipt remained. The late reply could not verify the workflow. |
| Dirty editor before consent | 0 | 0 | Cancelled before pairing. Manual input remained intact. |
| Source process exits before claim | 1 before exit | 0 | Failed. No restart or second call. |
| Reload before claim | 1 | 0 | The invitation was spent. The source refused a subsequent claim. |
| Editor revoked while the source reply was held | 1 | 0 | Cancelled. The relay discarded the outstanding evidence, and a fresh claim returned `handoff_spent`. |

The [Rust schema tests](../../packages/rust/schema/tests/handoff.rs) applied
the same 21 envelope variants as the JavaScript SDK. Five failed decoding,
15 more differed from the trusted evidence and one matched. The Rust source
and Node pipe tests also checked single-use pairing, rejected or stale
claims, malformed frames, timeouts and child exit.

The first browser run failed waiting for native consent on the standalone
draft. After connecting the paired entry, a command trace detected a fourth
request on success. A completed claim now ends the exchange after `pair`,
`call_ticket` and `claim`. Separately, withholding the Rust reply while
revoking the editor initially left the call without a discard. The same
ordering now observes one discard and preserves the one committed call.

After the [build prerequisites](../../consumer/javascript/browser/README.md#open-the-standalone-file-offline),
run `sh scripts/check.sh consumer`, `sh scripts/check.sh javascript`,
`sh scripts/check.sh node-consumer` and `sh scripts/check.sh browser-wasm`.
For the focused browser rerun, use `node consumer/javascript/browser/acceptance.mjs --wasm`
after building the artifacts. The results above cover local handoff in one
direction. They make no guarantee about durable state after a process exit.

## 2026-12-13 — Cross-host object handoff

The [v1 contract](../cross-host-handoff.md) ran in a local development build
after `b2fa5b7` on macOS arm64 with Chrome 158.0.8127.108. The
[independent tabs](../../consumer/javascript/browser/tabs-acceptance.mjs)
loaded only the launcher, queue and editor files, with network access disabled.
Both applications used their own Wasm VM, registered DOM controls, verifier
and explicit grant. A deterministic local provider ran the two-step workflow.

Before the change, delaying delivery while the user edited and restored
`A005` let the old request save `A006`, increasing the save count from one
to two. A separate case delivered cancellation before the held request.
Initially the workflow missed its five-second stop bound. The same checks
passed after binding the destination edit revision and remembering the
cancellation for that request.

| Observation | Independent application state | Workflow |
| --- | --- | --- |
| Both grants, fresh documents | Queue displayed `A001` in 6 Effects. Draft saved it once and confirmed it in 10 Effects. | Verified |
| Refresh or close before delivery | The source call remained. Replacement editor saw zero input and click events. | Stopped |
| Close after save | One save on the original document, no writes on its replacement. | Possible partial effects |
| Fresh grant and new submission | Queue reached `A005`. New document saved once. | Verified |
| User edited and restored `A005` | Queue reached `A006`. Editor kept `A005` and its single save. A fresh request while dirty made no call. | Failed |
| Wrong source visit, substituted object or missing envelope | Each call remained. No draft edits or saves. The wrong visit produced no accepted envelope. | Failed |
| User called the next ticket before delivery | Queue moved from `A010` to `A011`. No draft writes. | Failed |
| Source revoked before delivery | Queue kept `A012`. No draft writes. | Cancelled |
| Draft revoked after save, reply delayed | A newly granted queue produced `A001`. One save remained and the late reply could not verify it. | Cancelled |

The SDK and the [Consumer port tests](../../consumer/javascript/browser/workflow/ticket-handoff.test.mjs)
both applied the [21 envelope cases](../../fixtures/handoff/v1.json).
An independent local check with Ajv 8.17.1 in Draft 2020-12 mode rejected
five cases by shape or version. Fifteen more passed the schema but failed
the binding check. Only the unchanged envelope was accepted. Replaying it
added no save. Run
`sh scripts/check.sh javascript` and `sh scripts/check.sh browser-wasm` to
repeat the checks. This evidence covers the two web applications under a
trusted local launcher. Native inter-application transport remains untested.

## 2026-12-12 — DOM events and action completion

On macOS arm64, Chrome 158.0.8127.108 loaded two independently bundled
copies of each development build in one page. Each pair had distinct
`Bridge` constructors. The earlier build was the
[two-copy installation check](#2026-12-12--registered-applications-with-two-sdk-copies)
below. The updated SDK tarball had SHA-256
`35fe5de867e50b8bad177d2ebd77aac0acd259cc78a70f54ec1bfd2c50be7900`.
Both were local builds after `7632b96` with the 0.3.6 package version.

The page bound Save in one bundle and a second button in the other. An
earlier Save listener retained the agent event and synchronously clicked
the second button. After detaching and disposing Save, the other bundle
bound the same element. The test dispatched the retained event to it and
then sent a fresh mouse click through Chrome.

| Observation | Earlier build | Updated build |
| --- | --- | --- |
| Attempt to bind the live Save button again | Accepted | `dom_control_already_bound` |
| Agent click reply | `ok` | `uncertain` |
| Original Save writes | 1 | 0 |
| Second button writes | 1 | 0 |
| Writes on the new binding after redispatch | 1 | 0 |
| Counter on that binding after the fresh mouse click | 2 | 1 |

The reply was uncertain because the DOM adapter had started. The independent
counters established the absence of a write. This browser comparison used
the JavaScript Bridge directly. The Node 24.6.0 EventTarget tests also
covered disposal before the first handler ran and synchronous validation
errors. The packed Consumer checked duplicate text and button bindings
in both installation directions.

Two separately controlled Node tests checked the ordering of application
callbacks and transport delivery.

- A synchronous handler committed once and queued another commit before
  returning or throwing. Originally the model and fresh observation showed
  two writes. They now show only the first. A returned Promise still allows
  commits while pending and loses that ability when settlement is observed.
- A transport handed the host a click and threw during the previous reply,
  or queued the click behind a rejection. Both cases originally wrote twice.
  Now the earlier text edit remains, the click is rejected without a handler
  call and the host waits for execution to settle. When failure arrives
  after the click committed, both writes remain. None of these failed
  deliveries produces a verifiable completion.

After building the SDK and worker with `sh scripts/check.sh javascript`
and `sh scripts/check.sh node-consumer`, rerun the focused tests with

```sh
node --test packages/javascript/test/{bridge,dom,registered-host}.test.mjs consumer/javascript/tests/sdk-copies.test.mjs
```

## 2026-12-12 — Registered applications with two SDK copies

On macOS arm64 with Node 24.6.0, the development checkout after
`7632b96` ran the [publication Consumer](../../consumer/javascript/tests/sdk-copies.test.mjs)
with the host and application in separate installation directories.
Both directories used the same packed SDK. The test confirmed that their
`Bridge` constructors differed and compiled the connection types with
TypeScript 5.9.3 in strict mode.

With the 0.3.6 release the first real worker run stopped at
`registered_application_detached`. After the change, the two installations
exchanged roles. In each direction the host published once in nine Effects
and read the published text through a fresh worker in two Effects. The
application model retained one publication and zero unrelated clicks.

The initial change that admitted the second constructor still delivered
one stale save after a same-value project switch. A second dynamic
attachment could also displace the original application's revision check.
With a revision reader bound to each adapter in the Bridge owner's SDK,
both cases rejected the old click with `stale_revision` and retained zero
writes. A new observation allowed a fresh click. Tests for cancellation,
revocation and detach waited for a blocked handler to finish after the
next connection opened. Its late commit and notification left the next
session unchanged.

For the [Wasm article test](../../packages/javascript/test/wasm/registered.mjs),
each SDK tarball was unpacked twice, under `packages/javascript` and
`consumer/javascript/node_modules/@leselang/bridge`. The same
[0.3.6 Wasm module](0.3.6-macos-arm64.json) ran in both checks. The original
tarball reproduced the attachment failure. The updated tarball passed
all five tests, including the twelve-Effect publication and independent
readback of both title and content. The regular browser suite also passed
47 checks and the Chrome 158 acceptance run. The two-copy check used
one Node realm. Chrome exercised the regular bundled pages.

```sh
npm run build --prefix packages/javascript
node --test packages/javascript/test/registered-application.test.mjs packages/javascript/test/dynamic-application.test.mjs
node --test consumer/javascript/tests/sdk-copies.test.mjs
node --experimental-wasm-jspi --test packages/javascript/test/wasm/registered.mjs
```

Run the Consumer with the worker built by `sh scripts/check.sh node-consumer`.
For the two-copy Wasm check, run the last command in the unpacked layout
described above. Both SDK packages carry the 0.3.6 manifest version.
The [release receipt](0.3.6-macos-arm64.json) identifies the original
package. The development tarball used for the final check had SHA-256
`80a1712e4a243bbd59e12544031d7e73977f9ce98ab6bd1450ba7bc346f44e1c`.

[Installation guidance](../javascript-sdk.md#when-the-application-and-host-install-the-sdk-separately)

## 2026-12-07 — Repeated article catalog discovery

On macOS 27.0.1 arm64 with Node 24.6.0, 24 pairs compared the article
Consumer with its original SDK and with the reusable declaration builder.
The release worker was identical. Each workload ran in a fresh Node process
per build and pair, alternating build order. Each process ran one first
call and five repeats. The table shows medians across processes in ms,
using each process's median for its repeats. The paired change uses the
median of the 24 after/before ratios.

| Timed work | Before (ms) | After (ms) | Paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| First publication including catalog module load | 23.71 | 23.91 | +1.1% | 8/24 |
| Repeat publication with fresh discovery and execution workers | 9.67 | 7.49 | −21.6% | 23/24 |
| Catalog callback within repeat publication | 1.960 | 0.00108 | −99.94% | 24/24 |
| Isolated repeat authoring with a mutable object base | 2.054 | 0.715 | −64.9% | 24/24 |

The first publication includes catalog module import and task declaration
setup plus the submission interval. SDK and application module imports
precede those intervals. Catalog module load alone went from 0.225 to
3.372 ms as declaration expansion moved to setup. Each repeat still
discovered the worker catalog, ran 12 program Effects in a fresh scope,
published exactly once and performed two independent application reads.
In the separately profiled repeats, the candidate spent 2.32 ms obtaining
the base description, 1.91 ms starting the execution worker through ready,
1.71 ms across its 25 exchanges and 0.256 ms preparing and compiling the
Lese program. These are medians of individual phases.

Both isolated input forms matched the shared Rust catalog and program
fixtures byte for byte. The real-worker regression replaced a fixed
declaration with a stricter `published_once` predicate. The same source
published once and verification identified the failed predicate. When the
next discovery withdrew `gui.click`, execution never started and the saved
article and publication count held their preceding values.
[Consumer regression](../../consumer/javascript/tests/verification.test.mjs) ·
[Benchmark commands](../../benchmarks/README.md#registered-gui-publication) ·
[Raw samples and build identities](../../benchmarks/baselines/2026-12-07-macos-arm64/catalog-authoring.ndjson.gz)

The focused SDK test first failed with `createSemanticCatalogBuilder is not a function`
and passed after the builder was exported. The consumer test exercises the same
public entry point with a real worker.

```sh
node --test --test-name-pattern='reusable catalog builder|rediscovery applies a changed' packages/javascript/test/semantic-authoring.test.mjs consumer/javascript/tests/verification.test.mjs
```

The `javascript`, `node-consumer`, `consumer`, `docs` and `tensor` check
groups passed. The Node run included the external packed SDK Consumer.
The 45 Node-hosted Wasm, page link, tab grant and routed host tests also passed.

## 2026-12-07 — Independent application readback

The registered application captures the property descriptors returned by each
control reader before invoking the next reader. When two readers reused the
same object and the second changed its value, the first row retained the
value that its reader saw. Each call returned independent, mutable plain
records in declaration order. The SDK kept the escaped 128 KiB inventory
bound, the 64-byte role bound and the normalization of a click count of
`-0` to `0`. Two controls required two descriptor captures, zero subsequent
per-field descriptor reads and zero JSON parses. The previous build performed
14 additional field reads and one parse.
[Application tests](../../packages/javascript/test/registered-application.test.mjs)

In the real-worker Consumer an article publication returned a valid report,
but the final application read supplied an accessor for the title value.
Verification returned `observation_invalid` with possible partial effects.
The accessor was never invoked. A new read-only task verified the saved
body, and the application recorded one title edit, one body edit and one
publication. A separate comparison with the previous SDK exercised 312
application readbacks with permuted keys, ordinary and null prototypes, and
valid or malformed fields on either of two controls. Both builds returned the
same 96 successful observations and the same diagnostics in the 216 rejections.
[Consumer regression](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 running macOS 27.0.1 and Node 24.6.0, eight pairs compared
the two SDKs in separate processes, alternating which build ran first. Each
process ran 64 warm-ups and 16 batches of 24 runs per case. Times are the
medians of the eight process medians in µs per run.

| Timed operation | Controls | Previous | Current | Pairs favoring current |
| --- | ---: | ---: | ---: | ---: |
| Canonical snapshot of application rows | 4 | 7.99 | 7.49 | 8/8 |
| Canonical snapshot of application rows | 48 | 96.19 | 87.93 | 8/8 |
| Registered application `observe()` | 4 | 19.77 | 14.20 | 8/8 |
| Registered application `observe()` | 48 | 224.13 | 156.61 | 8/8 |
| Host with an application supplying prebuilt rows | 4 | 100.74 | 100.73 | 4/8 |
| Host with an application supplying prebuilt rows | 48 | 668.06 | 664.85 | 4/8 |
| Host using registered application readers | 4 | 151.30 | 131.83 | 8/8 |
| Host using registered application readers | 48 | 1,187.14 | 975.64 | 8/8 |

Both host benchmarks used a prebuilt transport report. The registered-reader
case checked one submission, two application observations and three total reads
of each control, including Bridge registration. Replacing the published state
after execution produced `after_observation_mismatch`. Worker startup,
compilation, VM execution and IPC are outside these timings.

[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Batch times and SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/application-readback.ndjson)

## 2026-12-07 — Control snapshots from decoded reports

The registered JavaScript host now reads the seven control fields directly
from rows owned by the report decoder. It checks the row shape and exact
unsigned 32-bit click count, orders a new snapshot by identifier and compares
its canonical JSON with the independent application observation. A regression
with two controls before and after publication counted 28 repeated property
descriptor reads in the previous build and zero in the new build. Both yielded
the same snapshots and preserved the original report. A malformed control in
the first inventory also stops verification before that inventory is serialized.
[Snapshot tests](../../packages/javascript/test/registered-evidence.test.mjs)

A comparison with the previous build exercised inventory lengths 0, 1, 4, 64
and 65, seven field orders, and changes to either side of the report. Both
builds accepted 196 cases with byte-identical snapshots and rejected 364.

Application callbacks still supply two independent observations. In the
real-worker test a publication completed, then a click count encoded as
`0.0` caused `observation_invalid`. A fresh read-only task verified the saved
content. The host recorded one title edit, one content edit and one publication.
[Real-worker test](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, eight pairs compared the
previous and current SDK in separate processes with alternating build order.
Each process warmed up with 64 runs per case and recorded 16 batches of 24.
Times in µs per run are medians of the eight process medians.

| Timed operation | Controls | Previous | Current | Reduction |
| --- | ---: | ---: | ---: | ---: |
| Make both snapshots from a decoded report | 4 | 26.57 | 10.69 | 59.8% |
| Make both snapshots from a decoded report | 48 | 337.06 | 146.89 | 56.4% |
| Execute and verify through the in-memory host | 4 | 119.39 | 101.53 | 15.0% |
| Execute and verify through the in-memory host | 48 | 867.77 | 677.48 | 21.9% |

Every pair favored the current SDK in all four cases. The full host benchmark
checks one submission and two application observations for each accepted
publication. The transport uses a prebuilt report. VM execution, worker startup
and IPC are outside these timings.
[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Batch timings and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/report-observations.ndjson)

## 2026-12-07 — Unique control selection in report verification

The JavaScript verifier checks that exactly one row of a report array matches
the requested field and string value. A second match ends the lookup. An
observed result and later predicates can reuse a successful lookup in the
same verification. The verifier retains only the successful selections the
declared paths actually use. The 32-row taskboard regression counted 32 identifier reads
for one observed result and three predicates, down from 128. Adding a second
matching row to the next report rejected the observed result. Tests also
distinguished before and after arrays, different fields and different values.
[Taskboard regressions](../../packages/javascript/test/tauri-board-semantics.test.mjs)

The independent Node Consumer published an article through the Rust worker,
then received a report with a duplicate title row. The workflow stopped on
`predicate_evidence_invalid` at `title_input` and reported possible partial
effects. A fresh read-only task verified the saved title. The application
recorded one title edit, one content edit and one publication.
[Real-worker regression](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, each build ran in a fresh
process in eight pairs with alternating build order. Each process warmed up
with 64 runs per case and measured 16 batches of 24. The table gives the
median across processes of their median batch times, in µs per run.

| Timed operation | Controls | Previous | Current |
| --- | ---: | ---: | ---: |
| Verify decoded publication report | 4 | 4.15 | 3.92 |
| Reject duplicate title at row two | 4 | 7.72 | 1.01 |
| Verify decoded publication report | 48 | 20.45 | 11.03 |
| Reject duplicate title at row two | 48 | 11.98 | 1.80 |
| Execute and verify through the in-memory host | 4 | 119.37 | 118.97 |
| Execute and verify through the in-memory host | 48 | 865.68 | 857.53 |

The four isolated verification cases improved in all eight pairs. The full
host also decodes the report and checks two application observations. At each
inventory size, four pairs favored each build, so the measurements establish
no consistent full-host speedup.
[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Round samples and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/report-selectors.ndjson)

## 2026-12-07 — Bounded report decoding

The semantic verifier now checks each decoded JSON key and string value against
the 4,096-byte UTF-8 limit while reading the report. This includes nested and
application-defined metadata. A rejected field stops further token decoding
or object copying. Raw input still undergoes a whole-message size and Unicode
check before parsing. Plain strings can be taken directly from validated wire
text. Escaped strings go through the JSON string parser and decoded text check.

The independent Node Consumer published an article through a real Rust worker.
A 4,097-byte metadata field made the report fail with `invalid_report` and
possible partial effects. A fresh read-only task with a 4,096-byte field
verified the saved content. The host recorded one title edit, one content edit
and one publication.
[Consumer regression](../../consumer/javascript/tests/execution-failure.test.mjs)

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, two passes compared the
previous source-reuse build and the new SDK. Each pass alternated the builds
across 16 rounds of 24 reads. The second pass reversed the starting build.
The timings below are medians of per-round means for the raw report reader.
The rejected workload places an over-limit field before the inventories.

| Controls | Report | Previous → new (µs) | Reversed order (µs) |
| ---: | --- | ---: | ---: |
| 4 | Accepted | 31.60 → 18.99 | 32.71 → 19.01 |
| 4 | Rejected | 53.52 → 26.82 | 55.87 → 27.09 |
| 48 | Accepted | 331.01 → 193.28 | 330.44 → 192.76 |
| 48 | Rejected | 264.57 → 47.58 | 266.92 → 47.52 |

Measuring the full in-memory host in the shared Node process gave mixed
results. At 4 controls the candidate took 40.4% longer in the first pass and
10.9% less time in the reversed pass. At 48 controls the corresponding
changes were +3.8% and −13.4%.
[Benchmark commands](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Paired samples and SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/report-ingress.ndjson)

A follow-up used 12 pairs of fresh Node processes, one build per process,
alternating which build ran first. The same host benchmark ran with one SDK
argument per invocation. The median within-pair host time fell 2.3% for four
controls (7 of 12 pairs faster) and 3.3% for 48 (9 of 12 pairs faster).
[Isolated host samples](../../benchmarks/baselines/2026-12-07-macos-arm64/report-host-isolated.ndjson)

The focused regression first saw a later raw token parsed twice and a later
object descriptor visited twice across two rejected inputs. Both counts fell
to zero. Tests also covered the total 128 KiB limit, equivalently escaped keys,
unpaired surrogates and exact integers. The Rust Consumer suite, JavaScript SDK,
Tauri frontend and independent Node Consumer passed. All 15 shared GUI cases
agreed on outcome and retained state across Rust, Node and C#.

```sh
node --test --test-name-pattern='report admission stops|report limits count|plain wire strings|extension field byte bounds' \
  packages/javascript/test/semantics.test.mjs consumer/javascript/tests/execution-failure.test.mjs
```

## 2026-12-07 — Preparing a semantic task for repeated execution

On first preparation, the SDK records the last step that references each input
or binding when choosing helper parameters. The 20-step article publication
task required 20 step traversals in this analysis, down from 210. Its generated
Lese program matched the shared golden byte for byte.

An admitted catalog retains the generated source after a task's first successful
preparation. The cache holds at most eight sources of up to 16 KiB each. Every
preparation validates and owns its arguments and binds its verifier to those
inputs. Tests prepared a form twice with different text. Each verifier accepted
its own report and rejected the other's. A new catalog with a changed control
identifier produced the new source for the same task ID.

On an Apple M2 running macOS 27.0.1 and Node 24.6.0, two passes compared the
previous snapshot-optimized build with the new build. Both passes alternated
build order across 16 rounds. The second pass reversed the starting build.
Values are medians of per-round means.

| Timed operation | Previous → new | Reversed order |
| --- | ---: | ---: |
| First `publish_article` prepare on a fresh, already admitted catalog | 455.7 → 146.7 µs | 431.4 → 164.6 µs |
| Repeat prepare on the same catalog with fresh inputs | 433.5 → 4.4 µs | 412.9 → 4.8 µs |
| Repeat host execute and verify, 4 controls | 0.539 → 0.122 ms | 0.512 → 0.116 ms |
| Repeat host execute and verify, 48 controls | 1.312 → 0.888 ms | 1.260 → 0.874 ms |

The preparation benchmark checked the owned inputs, exact source, 12 expected
Effects and six named predicates on every plan. The host benchmark used an
in-memory transport and checked one submission, two independent reads and the
original report on each successful execution.
[Benchmark commands](../../benchmarks/README.md#javascript-semantic-task-preparation)
· [Raw samples and SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/semantic-source.ndjson)

The old and new SDKs produced identical source bytes, plans, Effect counts and
predicate identifiers on first and repeated preparation for all 29 tasks in the
nine shared semantic catalogs. The JavaScript SDK, Tauri frontend and independent
Node Consumer checks passed. The 15 GUI cases matched across Rust, Node and C#.

The focused regression counted repeated literal escaping on the second preparation
before the change. The new build generates the task once per catalog. After
building the SDK, run the source traversal, argument isolation and golden tests.

```sh
node --test packages/javascript/test/semantic-source.test.mjs packages/javascript/test/semantics.test.mjs
```

## 2026-12-07 — Registered control snapshots

The JavaScript host copies an application inventory once, orders the detached
rows by identifier, and serializes them once. It counts UTF-8 bytes while
checking surrogate pairs. The public workflow still reads the application
before execution and again at verification. A later edit causes the original
report to fail verification.

On an Apple M2 with Node 24.6.0 and macOS 27.0.1, the baseline was the
single-pass report verifier in the record below. Only the compiled
`registered-evidence.js` differed between builds. Each pass alternated both
builds for 16 rounds of 24 runs after 64 warm-ups per inventory and build.
The second pass reversed the starting build. Values below are medians of
per-round means.

| Timed work | Controls | Baseline → candidate | Reversed order |
| --- | ---: | ---: | ---: |
| One application snapshot | 4 | 63.63 → 11.23 µs | 53.14 → 11.24 µs |
| One application snapshot | 48 | 685.58 → 126.25 µs | 769.17 → 125.18 µs |
| Host execute and verify | 4 | 0.719 → 0.612 ms | 0.749 → 0.602 ms |
| Host execute and verify | 48 | 2.863 → 1.542 ms | 2.841 → 1.467 ms |

The snapshot benchmark compared the exact sorted bytes and checked that the
application retained its row order. The in-memory host benchmark checked the
original report, one submission, and two independent reads for each successful
iteration. The focused regression initially observed two serializations and one
parse per application snapshot. It now observes one serialization and zero
parses. A mixed-width 4,096-byte field went from two temporary byte buffers to
zero. Boundary tests also cover a 4,097-byte field, lone surrogates, negative
zero in application data, exact wire counts, and the 128 KiB escaped byte limit.

```sh
node --test packages/javascript/test/registered-evidence.test.mjs packages/javascript/test/registered-host.test.mjs
```

[Benchmark instructions](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Round samples and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/registered-snapshots.ndjson)

## 2026-12-07 — Single-pass registered report verification

The JavaScript registered host retains the bounded wire string until the caller
verifies it. After checking the plan, original bytes and live bindings, the host
decodes the report once for both the admitted task and the registered control
inventories. It then reads the current application state. Short semantic text
fields whose maximum possible UTF-8 size fits the limit skip the byte allocation.

On an Apple M2 with macOS 27.0.1 and Node 24.6.0, two runs compared the SDK at
`65fda9c` with the changed build in the same process. Each run alternated both builds
for 16 rounds of 24 executions per inventory. The repeat inverted the starting
build. Times are the median of the per-round means for `execute` plus
`verifyDetailed` using an in-memory article transport.

| Controls | Report bytes | Baseline → candidate (ms) | Repeat (ms) |
| ---: | ---: | ---: | ---: |
| 4 | 1,202 | 0.762 → 0.668 | 0.776 → 0.649 |
| 48 | 12,354 | 3.479 → 2.491 | 3.525 → 2.542 |

Each successful iteration checked the original report, one submission, and two
application observations. Changing the application after execution produced
`after_observation_mismatch`. The focused regression first counted two decodes
of a report-only token and now counts one. A short mixed-Unicode field went
from two temporary byte encodings to zero. A 4,096-byte field still passed and
a 4,097-byte field or an unpaired surrogate failed.
[Benchmark instructions](../../benchmarks/README.md#javascript-registered-host-report-verification)
· [Round samples and compiled SDK digests](../../benchmarks/baselines/2026-12-07-macos-arm64/registered-host-report.ndjson)

The JavaScript SDK, Tauri frontend and independent Node Consumer checks passed.
The real-worker Consumer retained one publication after rejecting a report with
a click count written as `0.0`. All 15 shared GUI cases agreed across Rust, Node
and C#, including one edit and zero clicks when cancelled after the edit.

## 2026-12-03 — Exact click counts in registered reports

On macOS arm64, the independent Node Consumer published an article with the
Rust worker. The test changed only the title control's click count in the
returned after-state from `0` to `0.0`. The business predicates still passed.
The previous host reported `verified`. The fixed host returned
`observation_invalid` with possible partial effects. A new read-only task
verified the saved article body, and application counters recorded one title
edit, one body edit, and one publication. [Consumer regression](../../consumer/javascript/tests/execution-failure.test.mjs)

The SDK tests exercised both inventories with integer endpoints, decimal and
exponent notation, negative zero and an out-of-range count. A floating-point
metric named `clicks` outside the inventories retained its application meaning.
The same three focused tests failed before the fix and passed afterward.
With the SDK and worker built, run from the repository root.

```sh
node --test --test-name-pattern='registered observation counts require u32|a floating-point observation count' \
  packages/javascript/test/registered-host.test.mjs consumer/javascript/tests/execution-failure.test.mjs
```

## 2026-12-03 — A review button becomes an editor during a click

On macOS arm64 the independent Node Consumer used the Rust worker to click a
review button. The handler committed a switch to a text field displaying
`awaiting confirmation`, then attempted a second commit after an await.
Before the fix the handler ran once and wrote twice. After the fix the task
failed with possible partial effects. A fresh read-only task found the text
field still displaying `awaiting confirmation`, with one click and one write.
[Worker regression](../../consumer/javascript/tests/registered-task.test.mjs)

The Bridge tests covered both button-to-field and field-to-button changes.
An action that ended after the first commit returned `ok`. An action that
attempted the second commit returned `uncertain` with `not_clickable` or
`not_editable` respectively. All three focused cases failed before the fix
and passed after it. With the SDK and worker built, run from the repository root.

```sh
node --test --test-name-pattern='rechecks the control role|a worker click that opens an editor' \
  packages/javascript/test/bridge.test.mjs consumer/javascript/tests/registered-task.test.mjs
```

## 2026-12-03 — Synchronous control reads at click admission

On macOS arm64 with Node 24.6.0, the independent Consumer used a local Rust
worker to write a note, then requested a review click. The control reader
returned a pending native Promise during the click's pre-action read.
Before the fix, adding the cached review fields to that Promise let the
click run and the task reported `verified`. A plain Promise refused the click
but its later rejection escaped to Node.

After the fix both requests failed with zero click-handler invocations. The
original note remained the only write. After the Promise rejected, a fresh
worker task verified the review still read `pending`. The SDK tests also
covered independent application observations and a Promise from another
JavaScript realm in live and disposed DOM bindings using a Node EventTarget
fixture. [Independent Consumer test](../../consumer/javascript/tests/registered-task.test.mjs)

The same five focused cases failed before the fix and passed afterward.
Run from the repository root with the independent Consumer's worker built.

```sh
npm run build --prefix packages/javascript
node --test --test-name-pattern='a Promise from a control reader' \
  packages/javascript/test/registered-application.test.mjs \
  packages/javascript/test/dom.test.mjs consumer/javascript/tests/registered-task.test.mjs
```

The `javascript` and `node-consumer` regression groups passed. The separate
`registered-gui` group matched observations and side effects across Rust, Node
and C# for all 15 shared GUI cases.

## 2026-12-02 — Explicit grants across independent tabs

Chrome 158.0.8127.107 on macOS arm64 opened the launcher, queue and draft as
three top-level tabs with networking and caching disabled. The native
relay was stopped. Each application loaded its own Rust/Wasm runtime. Chrome
input events clicked the grant buttons, and the same offline agent bound
the queue's verified string to the draft's title.

| Submission | Verified queue display | Observed draft and workflow result |
| --- | --- | --- |
| Draft declines its invitation | No call, display `A000` | Run disabled, zero inputs, clicks and saves |
| Both pages grant | `A001` | One input, one save click, receipt `confirmed`. Both steps verified, with 6 and 10 Effects. |
| Refresh before save delivery | `A002` | Workflow cancelled. The old draft received no additional input or click. The reloaded and newly granted draft each stayed empty. |
| Close before save delivery | `A003` | Workflow cancelled. The replacement stayed empty after granting and replaying the old request on its original port. |
| Close after save, before the reply arrives | `A004` | The old draft showed one confirmed save. The launcher reported possible partial effects. The replacement received zero inputs and zero save clicks. |
| New submission after reauthorization | `A005` | One input and one confirmed save of `A005` in the replacement. |

The acceptance driver delays one message on its original port to position
the interruption precisely. It reads the controls of each document and
counts DOM input and save events independently of the workflow report.
All three interruptions retained the verified queue step. One full run
measured 36 ms from refresh to cancellation, 28 ms from close before
delivery, and 2 ms from close after save. The test allows five seconds
for each observation. Reproduce with `sh scripts/check.sh browser-wasm`.
[Interactive example](../../consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs) · [Chrome acceptance](../../consumer/javascript/browser/tabs-acceptance.mjs)

## 2026-12-02 — Verified ticket transfer between offline pages

Chrome 158.0.8127.107 on macOS arm64 opened `workflow.html` with the native
relay stopped and browser networking and cache disabled. One parent workflow
session connected the two sandboxed documents to their own registered Rust/Wasm
hosts. Each click proposed two tasks, `call_ticket` followed by `save_draft`
with its title bound to the first task's verified string result.

| Submission | Queue count / screen | Saved title / count | Attempted steps | Effects / remaining Fuel |
| --- | --- | --- | --- | --- |
| First call | 1 / `A001` | `A001` / 1, confirmed | Call, save | 6 / 9,813 and 10 / 9,575 |
| Second call in the same documents | 2 / `A002` | `A002` / 2, confirmed | Call, save | 6 / 9,813 and 10 / 9,567 |
| Stalled display in fresh documents | 1 / `A000` | Empty / 0, idle | Call, failed `display_matches_call` | 6 / 9,813 |

Five fresh browser processes repeated the two transfers and the stalled
display. The test inspected the compiled module's registered-runtime exports
in each document, read the controls through Chrome's isolated test world and
compared them with the raw Rust snapshots. For the stalled display
it counted zero draft input events and zero save-button clicks. The first
step reported possible partial effects. Its queue call remained recorded, and
the draft page received no executable plan. The offline run produced no HTTP,
WebSocket or sibling-file requests. Reproduce with `sh scripts/check.sh browser-wasm`.
[Interactive workflow](../../consumer/javascript/browser/README.md#call-a-ticket-and-save-it-in-the-other-page)

## 2026-12-02 — One offline agent in two web applications

On macOS arm64, Chrome 158.0.8127.88 ran both standalone applications through
the public `@leselang/bridge/wasm` entry. The draft's native and Wasm results
matched the two cases below, including source, raw reports and DOM. The ticket
queue used the same form controller and offline provider with its own
two-task catalog. On each fresh queue page, submitting the draft's
`save_draft` command failed before source generation. The count stayed at
zero and the display stayed at `A000`.

| Queue page | Command | Agent result | Count | Display | Effects | Remaining Fuel |
| --- | --- | --- | ---: | --- | ---: | ---: |
| Normal | `task advance_queue` | Integer `1`, verified | 1 | `A001` | 6 | 9,814 |
| Same page, after advancing | `task inspect_queue` | String `A001`, verified | 1 | `A001` | 2 | 9,945 |
| Stalled display | `task advance_queue` | Integer `1`, failed `display_matches_call` with possible partial effects | 1 | `A000` | 6 | 9,814 |
| Same page, after failure | `task inspect_queue` | String `A000`, verified | 1 | `A000` | 2 | 9,945 |

The runner read the visible counter and screen independently of the Rust
report for every submission. The native relay was already closed on first
navigation to the standalone files, with browser networking and caching
disabled. Chrome recorded Wasm compilation and zero HTTP, WebSocket or other
local file requests. Reproduce with `sh scripts/check.sh browser-wasm`.
[Browser Consumer guide](../../consumer/javascript/browser/README.md)

## 2026-12-02 — Offline Wasm and native draft parity

On macOS arm64 with Chrome 158.0.8127.88, the same agent form, catalog and DOM
handlers ran the two draft scenarios against the native worker and the embedded
Rust compiler and VM. After both native runs, the test closed the loopback
relay and created a fresh browser context. It disabled networking and caching
before opening the standalone HTML file. Chrome reported loading WebAssembly
and observed zero HTTP or WebSocket requests during either offline run.

| Submitted title | Agent result in both runs | Saved count | Receipt | Effects | Remaining Fuel |
| --- | --- | ---: | --- | ---: | ---: |
| 草稿 "A" ✓ | Verified, returned the submitted title | 1 | `confirmed` | 10 | 9,535 |
| 保留的草稿 B | Returned the title, failed `save_acknowledged`, reported possible partial effects | 1 | `pending` | 10 | 9,525 |

The generated programs and raw Rust reports matched exactly between runtimes.
The runner independently read the input, saved title, count and receipt from
the document and checked them against each report's before/after snapshots.
The failed verification retained one committed write. Reproduce with
`sh scripts/check.sh browser-wasm`. [Browser Consumer guide](../../consumer/javascript/browser/README.md)

## 2026-12-02 — Drafts in a regular Chrome tab

On macOS arm64, Chrome 158.0.8127.88 ran the
[draft Consumer](../../consumer/javascript/browser/README.md) headlessly with a
temporary profile. The test submitted each task through the page's agent form.
The offline provider read the declared catalog and generated Lese. The local
Rust worker executed ten Effects per submission. Each case started in its own
tab with a save count of zero.

| Input title | Agent outcome | Actual saved title | Save count | Acknowledgement | Remaining Fuel |
| --- | --- | --- | --- | --- | --- |
| 草稿 "A" ✓ | Verified | 草稿 "A" ✓ | 1 | `confirmed` | 9,535 |
| 保留的草稿 B | Verification failed at `save_acknowledged` | 保留的草稿 B | 1 | `pending` | 9,525 |

The runner read the rendered draft, saved title, counter and acknowledgement
from the DOM and compared them with the worker's report. The second program
returned the saved title and the agent reported possible partial effects.
The relay tests separately exercised a busy run, disconnection and a late
reply during a new execution. Reproduce both checks with
`sh scripts/check.sh browser-consumer`.

## Standalone JavaScript Consumer

Source guide: [javascript-sdk.md](../javascript-sdk.md).

On 2026-11-13, the standalone Node application ran on macOS using the package
entry and the real Rust compiler/VM. A task containing Chinese text, quotes,
a backslash and a newline returned Boolean `true`, nine Effects and 9,149
remaining Fuel. Its five-object report passed the caller's publish, callback
count and unchanged-control checks. The consumer tests also established that a
throw after commit preserves one publication and exits with failure.

The packed-package JavaScript execution and TypeScript declaration checks
passed independently of the repository's source imports. Explicit Node
transport tests passed for pre-sent replies and a stalled child. After migrating
the Tauri frontend to this same package, the real macOS WebView acceptance
passed both successful execution and failure after Save. Linux coverage is
configured in CI; this local record does not claim a Linux run.

## Tauri Form

Source guide: [typescript-host.md](../typescript-host.md).

On 2026-11-13, the host was exercised on a real macOS Tauri WebView:

- The direct form run with `TypeScript ✓` returned Boolean `true`,
  `verified: true`, nine Effects and 9,425 remaining Fuel.
- The independent catalog agent read the Tauri executable's actual catalog,
  generated its LeseLang task, executed it and independently accepted the
  program result and before/after public-state evidence. This used the same
  external agent executable as the AppKit workflow.
- A separate inspection of the native window's Accessibility tree confirmed
  the `tauri://localhost` page, `TypeScript 控件 ✓` in both the input and
  Saved message, one save, zero Other clicks and the page's Verified status.
  This was an independent Accessibility observation, not screenshot evidence.
- The native process regression passed both exit paths: the successful form
  exited zero; a form that completed Save before returning false exited one,
  with `verified: false` and the saved value still present. The Tauri event
  loop returns control to Rust main so the CLI preserves that outcome.

The visible form and saved state were produced by the TypeScript input and
asynchronous Save handlers. Initialization and final public-state checks remain
extra host queries outside the reported nine VM Effects. These results establish
this registered form's macOS desktop workflow; they do not claim a Linux GUI
run or control of arbitrary third-party Tauri applications.
