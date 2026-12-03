// Compare the registered-wire benchmark executables from two builds.
import assert from "node:assert/strict";
import { comparePairs, rustToolchain } from "./paired-binaries.mjs";

await comparePairs({
  suite: "registered-wire-pairs",
  toolchain: rustToolchain(),
  modes: ["short_text", "escaped_text"],
  configuration: { pairs: 32, warmup_sessions_per_mode: 2, sessions_per_batch: 32, writes_per_session: 64 },
  args: pair => pair % 2 ? ["--escaped-first"] : [],
  units(sample) {
    assert.equal(sample.sessions, 32);
    assert.equal(sample.writes_per_session, 64);
    assert.equal(sample.text_bytes, sample.mode === "short_text" ? 5 : 4080);
    assert.equal(sample.exchanges, 2 * sample.sessions * sample.writes_per_session);
    return sample.exchanges;
  },
});
