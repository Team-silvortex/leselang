import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "../../../paired-binaries.mjs";
await comparePairs({
  suite: "catalog-grant-start",
  modes: [2, 64, 65].flatMap(n => ["first", "second"].map(stage => `ops-${n}/${stage}`)),
  toolchain: rustToolchain(),
  configuration: { pairs: 32, hosts_per_batch: 96, warmup_batches: 2, sessions_per_fresh_host: 2, distinct_capability_per_operation: true, grants_per_start: 1, clock: "each host.start only; build, compile, two verified writes per session and session drop outside timer" },
  args: i => [String(i % 3)],
  units(row) {
    assert.equal(row.fresh_hosts, 96);
    assert.equal(row.sessions, 96);
    assert.equal(row.calls, 2 * row.sessions);
    assert.equal(row.balance, 2);
    assert.equal(row.fuel_left, 997);
    return row.sessions;
  },
});
