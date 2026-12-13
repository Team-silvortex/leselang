import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { root, runtimePaths } from "../../scripts/consumer-observations.mjs";
import { distribution } from "../registered-gui-stats.mjs";

const suite = "worker-reuse";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const sum = numbers => numbers.reduce((a, b) => a + b, 0);
const times = numbers => ({ ...distribution(numbers), mean: sum(numbers) / numbers.length });

function compare(rows) {
  return {
    pairs: rows.length,
    default_spawns: sum(rows.map(row => row.default_spawns)),
    sequential_spawns: sum(rows.map(row => row.sequential_spawns)),
    default_ns: times(rows.map(row => row.default_ns)),
    sequential_ns: times(rows.map(row => row.sequential_ns)),
    paired_change_pct: distribution(rows.map(r => 100 * (r.sequential_ns - r.default_ns) / r.default_ns)).p50,
  };
}

export function summarize(raw, pairs) {
  assert.ok(Number.isSafeInteger(pairs) && pairs >= 20 && pairs % 2 === 0);
  const results = {};
  for (const [index, task] of ["read_stock", "reserve_stock"].entries()) {
    const { cold, sustained } = raw[task];
    for (const rows of [cold, sustained]) {
      assert.equal(rows.length, pairs);
      for (const [i, row] of rows.entries()) {
        assert.equal(row.pair, i);
        assert.equal(row.first, (i + index) % 2 ? "sequential" : "default");
        assert.ok([row.default_ns, row.sequential_ns].every(ns => Number.isSafeInteger(ns) && ns > 0));
        assert.equal(row.default_spawns, 1);
        assert.equal(row.sequential_spawns, Number(rows === cold || i % 64 === 0));
      }
    }
    results[task] = { cold: compare(cold), sustained: compare(sustained),
      reused: compare(sustained.filter(row => !row.sequential_spawns)) };
  }
  return results;
}

export function archive(raw, metadata) {
  const bytes = Buffer.from(JSON.stringify(raw) + "\n");
  const compressed = brotliCompressSync(bytes);
  const summary = {
    schema_version: 1, suite, ...metadata,
    samples_sha256: sha(bytes), archive_sha256: sha(compressed),
    results: summarize(raw, metadata.configuration.pairs),
  };
  return { summary, compressed };
}

export function verify(summary, compressed) {
  assert.equal(summary.schema_version, 1);
  assert.equal(summary.suite, suite);
  assert.equal(sha(compressed), summary.archive_sha256);
  const bytes = brotliDecompressSync(compressed);
  assert.equal(sha(bytes), summary.samples_sha256);
  const raw = JSON.parse(bytes);
  assert.deepEqual(summarize(raw, summary.configuration.pairs), summary.results);
  return raw;
}

function verifyDirectory(dir) {
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
  verify(summary, readFileSync(join(dir, "samples.json.br")));
  console.log("Verified worker reuse samples and summary:", dir);
}

const exec = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
const digest = path => sha(readFileSync(join(root, path)));
function tree(dir, suffix) {
  const paths = readdirSync(join(root, dir), { recursive: true }).filter(path => path.endsWith(suffix)).sort();
  assert.ok(paths.length);
  return sha(JSON.stringify(paths.map(p => [p.replaceAll("\\", "/"), digest(join(dir, p))])));
}

async function run() {
  const { measure } = await import("./measure.mjs");
  const configuration = { pairs: 100, warmup: 20 };
  const { worker } = runtimePaths(true);
  const metadata = {
    measured_utc: new Date().toISOString(),
    driver_checkout: exec("git", "rev-parse", "HEAD"),
    driver_checkout_dirty: Boolean(exec("git", "status", "--porcelain")),
    machine: { cpu: cpus()[0].model, arch: process.arch, platform: process.platform, kernel: release(),
      rustc: exec("rustc", "--version"), node: process.version },
    configuration,
    sha256: {
      worker: sha(readFileSync(worker)), sdk_js: tree("packages/javascript/dist", ".js"),
      driver: tree("benchmarks/worker-reuse", ".mjs"), stats: digest("benchmarks/registered-gui-stats.mjs"),
      bindings: digest("consumer/javascript/agent/generated/bindings.mjs"),
      stock: digest("consumer/javascript/agent/stock.mts"), verifier: digest("consumer/javascript/agent/stock-tasks.mjs"),
      operations: digest("consumer/javascript/agent/operations.mjs"),
      cases: digest("fixtures/application-operations/direct-task-outcomes.json"),
      catalog: digest("fixtures/host-semantics/stock-tasks-v1.json"),
    },
  };
  const raw = await measure(worker, configuration.pairs, configuration.warmup);
  const { summary, compressed } = archive(raw, metadata);
  const parent = join(root, "target/benchmarks");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, suite + "."));
  writeFileSync(join(dir, "samples.json.br"), compressed);
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  verifyDirectory(dir);
  for (const [task, result] of Object.entries(summary.results)) console.log(task, result);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (!args.length) await run();
  else if (args.length === 2 && args[0] === "--verify") verifyDirectory(args[1]);
  else throw new Error("Usage: node benchmarks/worker-reuse/run.mjs [--verify DIRECTORY]");
}
