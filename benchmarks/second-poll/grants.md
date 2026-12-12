# Live grants in two-Effect sessions

The scalar embedding benchmark starts a fresh session with `canvas.write`,
performs two host writes and checks the returned value against the host's
balance. The zero-argument program returns 2 with 997 Fuel. With one
integer operand it returns 4 with 995 Fuel. The original session copied the
grant into a `String` and allocated a vector to hold it. That cost occurred
once per session and again on each replacement of its grants.

## What is stored

A frozen host with one registered operation can decide whether its sole slot
is allowed as soon as the caller supplies the live grants. A session on a
larger host owns its grant names and remembers the last operation slot that
matched them. A different slot requires an exact name match. The single-name
case uses the same owned storage as argument names. Short names fit inline
(23 bytes on this target, 11 on Wasm32) and longer names use a boxed string.
Replacing the grants replaces the entire snapshot, including the remembered
slot. The registry and other sessions hold no part of that decision.

The lease, serial, pending request, Fuel and result checks still run through
the ordinary `poll → authorize → dispatch → accept` interface. The independent
Consumer changes permissions between those calls, withholds and restores
permission to accept an already committed write, and checks two live sessions
using the same host. It also exercises duplicate and unknown grants, UTF-8
names of 11 to 128 bytes, shared capabilities and distinct slots 63 and 64.
Both new test bodies ran on macOS arm64 and in a Wasm32 module executed by Node.
[Independent Consumer cases](../../consumer/tests/embedding.rs) ·
[Wasm32 observations and source hashes](../baselines/2026-12-07-macos-arm64/short-grant-sessions/wasm-consumer.json)

## Allocation evidence

The Release counting allocator ran separately from the timing binaries.
Counts below were identical across three measured rounds. Requested bytes
include calls to the allocator during the named operation. In the normal
two-Effect program the one remaining allocation at start is the session lease.

| Boundary, Apple M2 | Before | Retained |
| --- | ---: | ---: |
| Start with one operation and `canvas.write` | 3 allocations, 60 B | 1 allocation, 24 B |
| Replace `page.read` with `page.write`, one operation | 2 allocations, 2 frees | 0 allocations, 0 frees |
| Zero arguments, each request-producing poll | 1 allocation, 192 B | 1 allocation, 192 B |
| One integer, each request-producing poll | 2 allocations, 256 B | 2 allocations, 256 B |

The allocation checks first failed on the original implementation for
single-grant start and replacement. A separate regression starts a fresh
64-operation host, grants only the final operation, runs it, then starts it
again. Each start in the retained build allocated 24 B once. Both sessions
returned 63 and retained 9 Fuel.
[Allocator counts, build identities and original records](../baselines/2026-12-07-macos-arm64/short-grant-sessions/allocations.json.gz)

## Timing the retained implementation

On an Apple M2 with Rust 1.98.0, each run alternated the build order for 32
pairs, warmed each workload twice and measured 4,000 sessions per batch.
The table gives medians of batch means in ns and the median of the changes
within the 32 pairs. Whole-session timings use one timer around the batch.
The public phase benchmark brackets the individual API boundaries.

| Workload | Run 1, before → after | Paired change | Run 2, before → after | Paired change |
| --- | ---: | ---: | ---: | ---: |
| Zero arguments, full session | 675 → 622 | −7.99% | 674 → 616 | −8.33% |
| One argument, full session | 855 → 792 | −7.46% | 851 → 793 | −6.16% |
| Zero arguments, first poll | 198 → 185 | −6.25% | 199 → 187 | −6.45% |
| Zero arguments, second poll | 256 → 274 | +6.78% | 258 → 275 | +6.24% |
| One argument, second poll | 342 → 335 | −1.72% | 341 → 335 | −2.35% |

Session startup fell from 63–64 to 42 ns and the final verification/drop
interval from 61–62 to 35 ns. The three wider operand workloads improved
by 3.78–5.49% on paired session medians. The ordered eight-argument workload
had a batch-mean p95 of 2,589 → 2,989 ns in the first run and 2,047 → 1,853 ns
in the repeat. The higher zero-argument second-poll mean recurred. On the
separate per-call probe its pooled p95 was 292 → 292 ns in both runs.
Single-argument pooled p95 was 375 → 375 ns in both. Retain the individual
call durations when evaluating that tail.
[Whole sessions](../baselines/2026-12-07-macos-arm64/short-grant-sessions/summary.json) ·
[Repeat sessions](../baselines/2026-12-07-macos-arm64/short-grant-sessions/repeat-summary.json) ·
[Public phases](../baselines/2026-12-07-macos-arm64/short-grant-phases/summary.json) ·
[Repeat phases](../baselines/2026-12-07-macos-arm64/short-grant-phases/repeat-summary.json) ·
[Individual calls](../baselines/2026-12-07-macos-arm64/short-grant-tails/summary.json) ·
[Repeat calls](../baselines/2026-12-07-macos-arm64/short-grant-tails/repeat-summary.json) ·
[Run 1 samples](../baselines/2026-12-07-macos-arm64/short-grant-tails/samples.delta-v1.ndjson.br) ·
[Repeat samples](../baselines/2026-12-07-macos-arm64/short-grant-tails/repeat-samples.delta-v1.ndjson.br) ·
[Restore the archived samples](tails.md#restore-the-archived-samples)

### First start on a fresh host

Each batch created 96 hosts with distinct capabilities and granted the last
operation. The timer covers only `Host::start`. Registration and compilation
precede it. Both sessions on each host executed and verified both writes
after their respective timers stopped.

| Registered operations | First start, run 1 (ns) | First start, run 2 (ns) |
| ---: | ---: | ---: |
| 2 | 72.51 → 59.22 | 74.41 → 62.29 |
| 64 | 77.64 → 60.51 | 79.22 → 63.82 |
| 65 | 78.52 → 62.19 | 80.33 → 65.04 |

These are medians of batch means. The 64-operation first-start batch-mean
p95 increased from 107 to 133 ns and from 122 to 475 ns, even as its median
fell. This benchmark retains batch totals. The original timing cannot
attribute those increases to any particular startup call.
[First and second starts](../baselines/2026-12-07-macos-arm64/short-grant-catalog-start/summary.json) ·
[Repeated starts](../baselines/2026-12-07-macos-arm64/short-grant-catalog-start/repeat-summary.json)

A separate whole-session comparison kept the catalog warm and called its last
operation twice with one integer. With 64 registered operations the paired
median change was −6.45% / −6.81% for a single grant and −6.59% / −7.22% for
four grants. With 65 operations it was −7.35% / −7.40% and −8.75% / −8.20%.
The eight workload variants also cover a 42-byte grant and multi-grant lists
on a single-operation host. Every one of their 4,096,000 measured sessions
completed both writes with the expected value and Fuel.
[Catalog results](../baselines/2026-12-07-macos-arm64/short-grant-catalog/summary.json) ·
[Repeated catalog results](../baselines/2026-12-07-macos-arm64/short-grant-catalog/repeat-summary.json)

## Alternatives measured

Storing only a short grant name inline reduced single-argument session time
by 2.00% and 2.32%, but its second poll took 7.83% and 9.14% longer.
Another candidate indexed the capabilities of an entire frozen registry on
first use and kept a 64-bit mask in each small-catalog session. At 64
distinct capabilities the first start rose from 79 to 4,163 ns and from
87 to 4,410 ns. The allocator measured 71 allocations requesting 8,698 B
at that boundary. The comparison selected the session-local approach above.
[Inline-name public phases](../baselines/2026-12-07-macos-arm64/short-grant-phases/prototype-summary.json) ·
[Repeated inline-name phases](../baselines/2026-12-07-macos-arm64/short-grant-phases/prototype-repeat-summary.json) ·
[Indexed first starts](../baselines/2026-12-07-macos-arm64/short-grant-catalog-start/indexed-summary.json) ·
[Repeated indexed first starts](../baselines/2026-12-07-macos-arm64/short-grant-catalog-start/indexed-repeat-summary.json)

## Reproduce

Use two private copies of revision `952d66a`. In the baseline copy use
`crates/leselang-vm/src/embedding.rs` and
`crates/leselang-vm/src/embedding/environment.rs` from `7b1bd91`. Keep
the benchmark source and toolchain identical in both copies. Build the
timing executables first, then run each comparison twice, sequentially. Run
the allocation assertions on the retained implementation. The baseline is
expected to fail the short-grant budget.

```sh
cargo bench --locked --offline -p leselang-vm --bench effect-arguments --no-run
cargo bench --locked --offline -p leselang-vm --bench effect-allocations -- --check-grants --check-polls
node benchmarks/compare-effect-arguments.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-effect-phases.mjs BEFORE_BINARY AFTER_BINARY
node benchmarks/compare-poll-tails.mjs BEFORE_BINARY AFTER_BINARY
```

For the long-name, four-grant and 64/65-operation workloads, apply the
[catalog workload patch](../baselines/2026-12-07-macos-arm64/short-grant-catalog/workload.patch)
to the benchmark in both copies, rebuild and pass those executables to the
[catalog comparison driver](../baselines/2026-12-07-macos-arm64/short-grant-catalog/compare.mjs).
For the fresh-host comparison, replace the private copies of
`crates/leselang-vm/benches/effect-arguments.rs` with the archived
[startup workload](../baselines/2026-12-07-macos-arm64/short-grant-catalog-start/workload.rs),
rebuild, and pass those two executables to the
[startup driver](../baselines/2026-12-07-macos-arm64/short-grant-catalog-start/compare.mjs).
