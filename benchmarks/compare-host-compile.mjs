// Compare both compilation paths using one bench executable and the same Host per pair.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cpus, release } from "node:os";
import { resolve } from "node:path";
import { distribution } from "./registered-gui-stats.mjs";
import { rustToolchain } from "./paired-binaries.mjs";

assert.equal(process.argv.length, 3, "Usage: node benchmarks/compare-host-compile.mjs HOST_COMPILE_BENCH");
const binary = resolve(process.argv[2]);
const rounds = 24;
const sizes = [1, 25, 32, 64];
const cases = ["pure-repeat", "effects-repeat", "effects-three", "effects-single"];
const pairs = [];
for (let round = 0; round < rounds; round++) {
  const stdout = execFileSync(binary, [String(round)], { encoding: "utf8" });
  const samples = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(samples.length, sizes.length * cases.length);
  assert.deepEqual(new Set(samples.map(s => `${s.case}:${s.operations}`)),
    new Set(sizes.flatMap(size => cases.map(name => `${name}:${size}`))));
  for (const sample of samples) {
    assert.equal(sample.programs, 96);
    assert.equal(sample.scoped_first, round % 2 === 1);
    assert.ok([sample.ordinary_ns, sample.scoped_ns].every(n => Number.isSafeInteger(n) && n > 0));
    pairs.push({ round: round + 1, ...sample });
  }
}
const results = sizes.flatMap(operations => cases.map(name => {
  const rows = pairs.filter(sample => sample.operations === operations && sample.case === name);
  const changes = rows.map(row => (row.scoped_ns / row.ordinary_ns - 1) * 100);
  return { operations, case: name,
    ordinary_ns: distribution(rows.map(row => row.ordinary_ns / row.programs)),
    scoped_ns: distribution(rows.map(row => row.scoped_ns / row.programs)),
    paired_change_pct: distribution(changes).p50, faster_pairs: changes.filter(change => change < 0).length };
}));
const version = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
console.log(JSON.stringify({ suite: "host-compile", schema_version: 1, rounds, warmup_rounds_per_process: 2,
  driver_checkout: version("rev-parse", "HEAD"), driver_checkout_dirty: Boolean(version("status", "--porcelain")),
  cpu: cpus()[0].model, arch: process.arch, kernel: release(), platform: process.platform,
  node: process.version, ...rustToolchain(), binary_sha256: createHash("sha256").update(await readFile(binary)).digest("hex"),
  results, pairs }));
