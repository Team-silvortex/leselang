import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../../scripts/consumer-observations.mjs";
import { inventoryMetadata, sampleArchive, sha } from "../worker-reuse/archive.mjs";
import { summarize, summarizeTask, warmTail } from "./stats.mjs";

const suite = "effect-exchange";
export const { archive, verify } = sampleArchive(suite, summarize);
export const worker = join(root, "target/benchmarks/exchange-build/release",
  "leselang-agent-worker" + (process.platform === "win32" ? ".exe" : ""));

function report(dirs) {
  const trials = dirs.map(dir => {
    const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
    const raw = verify(summary, readFileSync(join(dir, "samples.json.br")));
    console.log("Verified", dir);
    return { raw, summary };
  });
  assert.equal(new Set(trials.map(t => t.summary.samples_sha256)).size, trials.length);
  for (const { summary } of trials) {
    assert.deepEqual(summary.sha256, trials[0].summary.sha256);
    assert.deepEqual(summary.machine, trials[0].summary.machine);
    assert.equal(summary.configuration.invocations, trials[0].summary.configuration.invocations);
    assert.equal(summary.configuration.nodePhases, trials[0].summary.configuration.nodePhases);
    assert.equal(summary.configuration.reportPhases, trials[0].summary.configuration.reportPhases);
  }
  const rows = [], tails = [];
  for (const version of ["v1", "v2"]) {
    for (const task of ["read_stock", "reserve_stock"]) {
      const samples = trials.flatMap(t => t.raw[version][task]);
      const result = summarizeTask(task, samples);
      if (trials[0].summary.configuration.invocations) {
        const { calls, durations, middle, tail } = warmTail(samples);
        for (const [part, { p50, p95 }] of Object.entries(durations)) {
          tails.push({ version, task, calls, part, p50, p95, middle_mean: Math.round(middle[part]),
            tail_mean: Math.round(tail[part]), delta: Math.round(tail[part] - middle[part]) });
        }
      }
      const { exchange: e } = result;
      rows.push({ version, task, pairs: result.pairs, plain_ns: result.plain_ns.p50,
        probe_delta_pct: result.paired_change_pct.toFixed(2),
        p50_ns: e.exchange_ns.p50, p95_ns: e.exchange_ns.p95,
        ...Object.fromEntries(["ipc", "json", "handler", "other", "application"].map(key =>
          [key + "_pct", e[key + "_ns"].share_pct.toFixed(2)])) });
    }
  }
  console.table(rows);
  if (tails.length) console.table(tails);
}

async function run(reverse, invocations) {
  const { measure, measureInvocations } = await import("./measure.mjs");
  const configuration = { pairs: 1024, warmup: 128, reverse,
    ...(invocations ? { invocations, nodePhases: true, reportPhases: true } : {}) };
  const metadata = inventoryMetadata(worker, configuration, undefined, "benchmarks/effect-exchange");
  for (const file of ["measure", "archive"]) {
    metadata.sha256["shared_" + file] = sha(readFileSync(new URL("../worker-reuse/" + file + ".mjs", import.meta.url)));
  }
  const collect = invocations ? measureInvocations : measure;
  const { summary, compressed } = archive(await collect(worker, configuration), metadata);
  const parent = join(root, "target/benchmarks");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, suite + "."));
  writeFileSync(join(dir, "samples.json.br"), compressed);
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  report([dir]);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const invocations = args[0] === "--invocations";
  if (invocations) args.shift();
  if (!args.length || (args.length === 1 && args[0] === "--reverse")) await run(Boolean(args.length), invocations);
  else if (!invocations && args[0] === "--verify" && args.length > 1) report(args.slice(1));
  else throw new Error("Usage: node benchmarks/effect-exchange/run.mjs [--invocations] [--reverse] | --verify DIR ...");
}
