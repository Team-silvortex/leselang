# C# worker startup on macOS

The C# Consumer starts a new worker for each publication and for each of its
two independent readbacks. The same 15 registered GUI scenarios therefore
start 45 sequential workers per suite. Every run checks the result, the
operation trace, the numbers of committed edits and clicks, and both readbacks
against the shared fixture. The two cancelled primaries contribute their
startup times as well. [Fixture](../fixtures/registered-gui/README.md)

In the profiled runs, the synchronous interval begins immediately before
`Process.Start` and ends when it returns. The ready interval then runs until
the Consumer reads and validates the worker's `profile_ready` record. This
includes scheduling, pipe I/O and host-side parsing. The ordinary runs use
the existing protocol directly and time the entire suite.
[Timer boundaries](../consumer/dotnet/GuiWorker.cs)

## Reproduce

Build the Release artifacts once. Set `DOTNET10` and `DOTNET11` to the
absolute paths of the respective `dotnet` executables. Their
`--list-runtimes` output must include the exact versions supplied to the
comparison. Both sides use the same physical Consumer DLL and worker.

```sh
sh scripts/check.sh benchmark-registered-gui --warmup 0 --samples 1
worker=target/release/leselang-agent-worker
consumer=target/dotnet/bin/LeseLang.Consumer/release/LeseLang.Consumer.dll
compare_startup() {
  node benchmarks/compare-dotnet-startup.mjs "$worker" "$consumer" \
    "$DOTNET10" 10.0.5 "$DOTNET11" 11.0.0 "$@"
}
compare_startup --mode profile
compare_startup --mode control
compare_startup --mode profile --reverse
compare_startup --mode control --reverse
```

Each pass discards three warm-up pairs, then records 30 pairs. The first
fixture case rotates each round. Both runtimes receive the same order, and
the driver alternates which runtime goes first. The reversed passes swap the
starting runtime at every position. The driver records suite and per-case
times as NDJSON and fingerprints both runtimes and the shared inputs before
and after measurement. [Benchmark driver](compare-dotnet-startup.mjs)

## Apple M2, macOS 27.0.1

The comparison used .NET 10.0.5 and an isolated .NET 11.0.0 arm64 runtime
with the same Release `net10.0` assembly. The downloaded runtime archive's
SHA-512 matched Microsoft's release manifest. On macOS, .NET 10.0.5 takes
the fork/exec path. The synchronous call includes waiting for exec and
setting up the parent's redirected streams. .NET 11.0.0 uses `posix_spawn`
for launches with the current user's credentials. The comparison measures
the effect of selecting the complete runtime for the host process.
[Release manifest](https://builds.dotnet.microsoft.com/dotnet/release-metadata/11.0/releases.json) ·
[.NET 10 native launch](https://github.com/dotnet/runtime/blob/v10.0.5/src/native/libs/System.Native/pal_process.c#L271-L335) ·
[.NET 10 stream setup](https://github.com/dotnet/runtime/blob/v10.0.5/src/libraries/System.Diagnostics.Process/src/System/Diagnostics/Process.Unix.cs#L412-L439) ·
[.NET 11 native launch](https://github.com/dotnet/runtime/blob/v11.0.0/src/native/libs/System.Native/pal_process.c#L558-L665)

| Per worker, median in ms | .NET 10.0.5 | .NET 11.0.0 | .NET 10.0.5, reversed | .NET 11.0.0, reversed |
| --- | ---: | ---: | ---: | ---: |
| Synchronous `Process.Start` | 15.157 | 0.237 | 14.120 | 0.244 |
| From return to validated ready frame | 1.879 | 1.547 | 1.902 | 1.602 |
| From launch to validated ready frame | 17.077 | 1.788 | 16.135 | 1.847 |

Each per-worker median covers 1,350 launches. Component medians are
calculated separately. Summed within each suite, the synchronous call took
88.6% and 86.9% of launch-to-ready time under .NET 10.0.5 (median shares).
It took 14.3% in both passes under .NET 11.0.0, making the wait for ready
the larger part of the remaining startup time.

| Ordinary 15-case suite | .NET 10.0.5 p50 / p95, ms | .NET 11.0.0 p50 / p95, ms | Median paired change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| First order | 1,036.55 / 1,429.22 | 261.22 / 544.92 | −69.42% | 30/30 |
| Reversed | 896.05 / 1,126.33 | 249.21 / 276.58 | −71.85% | 30/30 |

Percent changes compare the two runtimes within each matched pair. The
ordinary runs include launching the Consumer, all 45 worker lifetimes, fixture
handling and verification. The profiled runs recorded 12,690 completed
protocol exchanges per runtime in each order. These measurements apply to the
macOS arm64 C# host with the specified runtimes.
[Build identities, per-pass results and raw sample hashes](baselines/2026-12-03-macos-arm64/dotnet-startup/summary.json)
