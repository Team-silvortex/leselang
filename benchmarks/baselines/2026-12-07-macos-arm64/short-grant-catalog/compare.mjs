import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "../../../paired-binaries.mjs";

// Both release binaries must include the accompanying workload.patch.
const modes = [
  "long-0", "long-1", "list-0", "list-1",
  "catalog64-single-1", "catalog64-list-1", "catalog65-single-1", "catalog65-list-1",
];

await comparePairs({
  suite: "session-grants-fallbacks",
  toolchain: rustToolchain(),
  modes,
  configuration: {
    pairs: 32, sessions_per_batch: 4_000, warmup_rounds_per_mode: 2,
    single_long_grant: "canvas.documents.persistence.changes.write",
    multiple_grants: ["workspace.group3", "workspace.group11", "canvas.audit", "canvas.write"],
    catalog_controls: "64 or 65 operations, sixteen distinct filler capabilities and the granted target registered last",
    workload: "two canvas.update Effects (zero/one argument); capability lookup matches the fourth grant in the list cases",
  },
  args: pair => [String(Math.floor(pair / 2) % modes.length)],
  units(sample) {
    const width = Number(sample.mode.at(-1));
    assert.equal(sample.sessions, 4_000);
    assert.equal(sample.calls, 8_000);
    assert.equal(sample.total, 2 + 2 * width);
    assert.equal(sample.fuel_left, 997 - 2 * width);
    return sample.sessions;
  },
});
