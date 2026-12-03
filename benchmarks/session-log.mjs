import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { AgentSession, createSessionLog } from "../packages/javascript/dist/index.js";
import { root } from "../scripts/registered-gui-consumers.mjs";
import { distribution } from "./registered-gui-stats.mjs";

const { values } = parseArgs({ options: {
  warmup: { type: "string", default: "8" },
  samples: { type: "string", default: "32" },
  batch: { type: "string", default: "4000" },
} });
function count(value, minimum, maximum) {
  const n = Number(value);
  assert.ok(/^\d+$/.test(value) && Number.isSafeInteger(n) && n >= minimum && n <= maximum,
    `expected an integer between ${minimum} and ${maximum}`);
  return n;
}
const warmup = count(values.warmup, 0, 100);
const samples = count(values.samples, 1, 500);
const batch = count(values.batch, 1, 100_000);
const modes = ["off", "filtered", "on", "jsonl"];
const build = execFileSync("cargo", ["build", "--quiet", "--offline", "--locked",
  "-p", "leselang-vm", "--profile", "bench", "--bench", "session-log",
  "--message-format=json-render-diagnostics"], { cwd: root, encoding: "utf8" });
const binary = build.trim().split(/\r?\n/).map((s) => JSON.parse(s))
  .find((r) => r.reason === "compiler-artifact" && r.target.name === "session-log")?.executable;
assert.ok(binary, "Cargo did not report the benchmark executable");
const rust = execFileSync(binary, [], {
  cwd: root, encoding: "utf8",
  env: { ...process.env, LESE_LOG_BENCH_WARMUP: String(warmup),
    LESE_LOG_BENCH_SAMPLES: String(samples), LESE_LOG_BENCH_BATCH: String(batch) },
});
const rows = rust.trim().split(/\r?\n/).map((line) => JSON.parse(line));

// Isolate the real agent phases, including catalog copying and verification,
// using a deterministic in-memory provider and host. Rust measures VM work.
const plan = { summary: "Read the counter", source: "fn main() = 3", arguments: {} };
let executions = 0;
const session = new AgentSession({
  provider: { async plan() { return plan; } },
  host: {
    async describe() { return { name: "counter" }; },
    async execute() { executions++; return 3; },
    verify(report) { return report === 3; },
  },
});
let delivered = 0;
let encodedLength = 0;
const sink = () => { delivered++; };
const encode = (record) => {
  encodedLength += (JSON.stringify(record) + "\n").length;
  delivered++;
};
const logs = { off: undefined,
  filtered: createSessionLog({ sessionId: "bench", minLevel: "error", sink }),
  on: createSessionLog({ sessionId: "bench", minLevel: "debug", sink }),
  jsonl: createSessionLog({ sessionId: "bench", minLevel: "debug", sink: encode }),
};
for (let round = 0; round < warmup + samples; round++) {
  for (let offset = 0; offset < modes.length; offset++) {
    const mode = modes[(round + offset) % modes.length];
    const log = logs[mode];
    executions = delivered = encodedLength = 0;
    const start = process.hrtime.bigint();
    for (let i = 0; i < batch; i++) {
      const result = await session.submit("Read the counter", log);
      assert.equal(result.status, "verified");
      assert.equal(result.report, 3);
    }
    const elapsed = Number(process.hrtime.bigint() - start);
    assert.equal(executions, batch);
    assert.equal(delivered, (mode === "on" || mode === "jsonl" ? 5 : 0) * batch);
    assert.equal(encodedLength > 0, mode === "jsonl");
    if (round >= warmup) rows.push({ workload: "js_agent", round: round - warmup + 1,
      mode, elapsed_ns: elapsed, sessions: batch, records: delivered });
  }
}

const results = {};
for (const workload of ["rust_two_effects", "js_agent"]) {
  const ns = {};
  for (const mode of modes) {
    const series = rows.filter((r) => r.workload === workload && r.mode === mode);
    assert.equal(series.length, samples);
    assert.ok(series.every((r, i) => r.round === i + 1 && r.sessions === batch && r.elapsed_ns > 0));
    ns[mode] = series.map((r) => r.elapsed_ns / batch);
  }
  results[workload] = Object.fromEntries(modes.map((mode) => [mode, {
    ns_per_session: distribution(ns[mode]),
    paired_delta_ns_p50: distribution(ns[mode].map((x, i) => x - ns.off[i])).p50,
    paired_delta_pct_p50: distribution(ns[mode].map((x, i) => (x / ns.off[i] - 1) * 100)).p50,
  }]));
}
const version = (binary, args) => execFileSync(binary, args, { cwd: root, encoding: "utf8" }).trim();
const rawSamples = rows.map((r) => JSON.stringify(r) + "\n").join("");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const artifacts = { rust_benchmark: sha256(await readFile(binary)) };
for (const path of ["index.js", "agent/log.js", "agent/session.js", "agent/data.js", "verification.js", "native-promise.js"]) {
  artifacts[path] = sha256(await readFile(join(root, "packages/javascript/dist", path)));
}
const report = {
  suite: "session-log", schema_version: 1, measured_utc: new Date().toISOString(),
  revision: version("git", ["rev-parse", "HEAD"]),
  dirty_worktree: version("git", ["status", "--porcelain"]) !== "",
  machine: { cpu: cpus()[0].model, platform: process.platform, kernel: release(), arch: process.arch,
    node: process.version, rustc: version("rustc", ["--version"]) },
  configuration: { warmup, samples, batch, order: modes, sinks: ["count-in-memory", "encode-jsonl-in-memory"] },
  artifacts_sha256: artifacts, samples_sha256: sha256(rawSamples),
  results,
};
const parent = join(root, "target/benchmarks");
await mkdir(parent, { recursive: true });
const directory = await mkdtemp(join(parent, "session-log."));
await writeFile(join(directory, "samples.ndjson"), rawSamples);
await writeFile(join(directory, "summary.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(results, null, 2));
console.log(`Benchmark output: ${directory}`);
