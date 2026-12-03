# Node worker frame decoding

On 2026-12-03 an Apple M2 running macOS 27.0.1 and Node 24.6.0 compared
two builds of the Node SDK. Only `dist/node/worker-protocol.js` differed.
The earlier 15-case profile spent 43.0% of Node suite time launching its
45 workers and waiting for them to become ready, 7.2% shutting them down
and 13.2% exchanging protocol messages after subtracting handler time.
The decoder change targets this last interval.
[Earlier gateway and worker measurements](worker-phases.md#registered-gateway-size-checks-2026-12-03)

### Frame cost

Both builds decode a complete UTF-8 frame. The candidate extracts literal
strings directly from the decoded text. Strings containing a backslash or
a control character go through the existing JSON parser. Each measured batch
decodes 4,096 frames after 2,048 warm-ups. The workload checks the decoded
object and a checksum over the measured results. Across 32 pairs, both
frames decoded faster in every pair.

| Version 3 frame, including LF | Before, µs/frame | After, µs/frame | Median paired change |
| --- | ---: | ---: | ---: |
| GUI write request, 373 bytes | 6.880 | 5.217 | −24.1% |
| Report with quotes, backslashes and multibyte text, 594 bytes | 4.814 | 4.420 | −8.9% |

### Real Consumer

Each suite starts a fresh Node Consumer that runs all 15 publication cases.
Each case uses one worker for its main task and two fresh workers for
independent readbacks. Both builds must match the fixture's outcome, trace
and application state. The driver rotates the case order, discards three
warm-up pairs and measures 30 pairs in alternating build order. The reverse
pass starts each pair with the other build. Columns headed p50 and p95 are
percentiles across whole suites. The percentage is computed within each pair.

| Ordinary suite | p50 before → after, ms | p95 before → after, ms | Paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Fixed worker, SDK change | 193.88 → 193.17 | 199.72 → 199.13 | −0.79% | 21/30 |
| Fixed worker, reversed | 202.22 → 201.38 | 216.27 → 219.25 | −0.22% | 17/30 |
| Gateway and SDK changes together | 205.39 → 201.83 | 234.84 → 219.19 | −1.39% | 21/30 |
| Gateway and SDK together, reversed | 202.87 → 201.56 | 246.88 → 235.85 | −1.08% | 24/30 |

The fixed worker was the candidate from the earlier gateway comparison. The
combined passes also used that comparison's original worker for the baseline.
All four ordinary passes saw smaller paired medians. The fixed-worker p95
moved in opposite directions across the two orders. A separate fixed-worker
profile measured 12,690 completed exchanges per SDK. Mean round trip including
the handler went from 80.45 to 75.22 µs. Subtracting the measured handler
time gave 64.01 to 58.81 µs per exchange.
[Digests, configuration and results](baselines/2026-12-03-macos-arm64/node-worker-decoding/summary.json)

The raw samples cover the [frame decoder](baselines/2026-12-03-macos-arm64/node-worker-decoding/decode.ndjson.gz),
[fixed worker](baselines/2026-12-03-macos-arm64/node-worker-decoding/control.ndjson.gz),
[reverse pass](baselines/2026-12-03-macos-arm64/node-worker-decoding/reverse.ndjson.gz),
[profile](baselines/2026-12-03-macos-arm64/node-worker-decoding/profile.ndjson.gz),
[combined changes](baselines/2026-12-03-macos-arm64/node-worker-decoding/combined.ndjson.gz)
and [combined reverse pass](baselines/2026-12-03-macos-arm64/node-worker-decoding/combined-reverse.ndjson.gz).

Build both SDKs with `npm run build --prefix packages/javascript` in their
respective checkouts. Supply package directories containing `package.json`
and `dist/` and a Release registered worker. To repeat a combined pass, add
`--baseline-worker ORIGINAL_WORKER` to the ordinary command.

```sh
node benchmarks/node-worker-decode.mjs --compare BEFORE_SDK/dist/node/worker-protocol.js AFTER_SDK/dist/node/worker-protocol.js
node benchmarks/compare-node-worker.mjs WORKER BEFORE_SDK AFTER_SDK
node benchmarks/compare-node-worker.mjs WORKER BEFORE_SDK AFTER_SDK --reverse
node benchmarks/compare-node-worker.mjs WORKER BEFORE_SDK AFTER_SDK --mode profile
```
