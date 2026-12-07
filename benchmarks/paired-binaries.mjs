import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { cpus, release } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { distribution } from "./registered-gui-stats.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const version = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
export const rustToolchain = () => ({ rustc: version("rustc", "--version") });

// Each binary emits one timed batch per mode. Workloads check their own output
// contract and supply the number of completed units represented by the timer.
export async function comparePairs({ suite, modes, configuration, units, env = {}, args = () => [],
  paths = process.argv.slice(2), command = binary => [binary], toolchain = {}, summarizeSamples }) {
  assert.equal(paths.length, 2, "Supply BEFORE_BINARY and AFTER_BINARY");
  const binaries = paths.map(path => resolve(path));
  const fingerprints = await Promise.all(binaries.map(async path => hash(await readFile(path))));
  const rows = [];
  const results = {};
  const pairs = configuration.pairs;
  for (let pair = 0; pair < pairs; pair++) {
    for (const index of pair % 2 ? [1, 0] : [0, 1]) {
      const [executable, ...prefix] = command(binaries[index]);
      const output = execFileSync(executable, [...prefix, ...args(pair)], {
        encoding: "utf8", env: { ...process.env, ...env },
      });
      const samples = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
      assert.deepEqual(samples.map(s => s.mode).sort(), [...modes].sort());
      for (const sample of samples) {
        const count = units(sample);
        assert.ok(Number.isSafeInteger(count) && count > 0);
        assert.ok(Number.isSafeInteger(sample.elapsed_ns) && sample.elapsed_ns > 0);
        rows.push({ pair: pair + 1, build: index ? "after" : "before", ...sample });
        const times = results[sample.mode] ??= [[], []];
        times[index].push(sample.elapsed_ns / count);
      }
    }
  }

  const statistics = {};
  for (const mode of modes) {
    const [before, after] = results[mode];
    statistics[mode] = {
      before_ns: distribution(before), after_ns: distribution(after),
      paired_change_pct: distribution(after.map((ns, i) => (ns / before[i] - 1) * 100)).p50,
      faster_pairs: after.filter((ns, i) => ns < before[i]).length,
    };
  }
  const raw = rows.map(row => JSON.stringify(row) + "\n").join("");
  const report = {
    suite, schema_version: 1, measured_utc: new Date().toISOString(),
    driver_checkout: version("git", "rev-parse", "HEAD"),
    driver_checkout_dirty: Boolean(version("git", "status", "--porcelain")),
    machine: { cpu: cpus()[0].model, arch: process.arch, kernel: release(),
      platform: process.platform, node: process.version, ...toolchain },
    configuration, binaries_sha256: { before: fingerprints[0], after: fingerprints[1] },
    samples_sha256: hash(raw), results: statistics,
  };
  if (summarizeSamples) report.sample_analysis = summarizeSamples(rows);
  const parent = join(root, "target/benchmarks");
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(join(parent, suite + "."));
  await writeFile(join(directory, "samples.ndjson"), raw);
  await writeFile(join(directory, "summary.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(statistics, null, 2));
  console.log(directory);
}
