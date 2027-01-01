import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { root } from "../../scripts/consumer-observations.mjs";
import { inventoryMetadata, sampleArchive, sha } from "../worker-reuse/archive.mjs";
import { effectTail, loopTail, reportTail, rotationStats, steadyTail, summarize, summarizeTask, warmTail } from "./stats.mjs";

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
    assert.equal(summary.configuration.rotationPhases ?? false, trials[0].summary.configuration.rotationPhases ?? false,
      "mixed rotation timing modes");
    assert.equal(summary.configuration.hostPhases ?? false, trials[0].summary.configuration.hostPhases ?? false,
      "mixed host timing modes");
    assert.equal(summary.configuration.loopPhases ?? false, trials[0].summary.configuration.loopPhases ?? false,
      "mixed loop timing modes");
    assert.equal(summary.configuration.deliveryPhases ?? false, trials[0].summary.configuration.deliveryPhases ?? false,
      "mixed delivery timing modes");
    assert.equal(summary.configuration.dispatchPhases ?? false, trials[0].summary.configuration.dispatchPhases ?? false,
      "mixed dispatch timing modes");
    assert.equal(summary.configuration.returnPhases ?? false, trials[0].summary.configuration.returnPhases ?? false,
      "mixed return timing modes");
    assert.equal(summary.configuration.resumePhases ?? false, trials[0].summary.configuration.resumePhases ?? false,
      "mixed resume timing modes");
  }
  const rows = [], tails = [], rotations = [], steady = [], reports = [], effects = [], loops = [];
  for (const version of ["v1", "v2"]) {
    for (const task of ["read_stock", "reserve_stock"]) {
      const samples = trials.flatMap(t => t.raw[version][task]);
      const result = summarizeTask(task, samples);
      if (trials[0].summary.configuration.rotationPhases) {
        const { calls, ...parts } = rotationStats(samples);
        for (const [part, { p50, p95 }] of Object.entries(parts)) {
          rotations.push({ version, task, calls, part, p50, p95 });
        }
      }
      function bands(table, { calls, durations, middle, tail }, label = { task }) {
        for (const [part, { p50, p95 }] of Object.entries(durations)) {
          table.push({ version, ...label, calls, part, p50, p95, middle_mean: Math.round(middle[part]),
            tail_mean: Math.round(tail[part]), delta: Math.round(tail[part] - middle[part]) });
        }
      }
      for (const [operation, stats] of Object.entries(effectTail(task, samples))) {
        bands(effects, stats, { operation });
      }
      if (trials[0].summary.configuration.invocations) bands(tails, warmTail(samples));
      if (trials[0].summary.configuration.hostPhases) bands(steady, steadyTail(samples));
      if (trials[0].summary.configuration.loopPhases) {
        for (const [window, stats] of Object.entries(loopTail(task, samples))) bands(loops, stats, { window });
      }
      if (trials[0].summary.configuration.reportPhases) bands(reports, reportTail(samples));
      const { exchange: e } = result;
      rows.push({ version, task, pairs: result.pairs, plain_ns: result.plain_ns.p50,
        probe_delta_pct: result.paired_change_pct.toFixed(2),
        p50_ns: e.exchange_ns.p50, p95_ns: e.exchange_ns.p95,
        ...Object.fromEntries(["ipc", "json", "handler", "other", "application"].map(key =>
          [key + "_pct", e[key + "_ns"].share_pct.toFixed(2)])) });
    }
  }
  console.table(rows);
  console.log("Effects on calls 3–63 ranked by each round trip (ns). handoff_ns includes outbound_ns and inbound_ns.");
  console.log("handler_ns = dispatch_ns + application_ns.");
  if (trials[0].summary.configuration.dispatchPhases) {
    console.log("dispatch_ns = before_callback_ns + after_callback_ns. Both include waits.");
  }
  if (trials[0].summary.configuration.returnPhases) {
    console.log("after_callback_ns = to_result_grant_ns + grant_to_stream_ns + stream_to_grant_ns + grant_to_encode_ns.");
  }
  if (trials[0].summary.configuration.resumePhases) {
    console.log("stream_to_grant_ns = record_ns + stream_exit_ns + exit_to_job_ns + job_to_grant_ns.");
    console.log("exit_to_job_ns = tick_ns + between_ns. Both include possible waits and observer overhead.");
  }
  if (trials[0].summary.configuration.deliveryPhases || trials[0].summary.configuration.loopPhases) {
    console.log("pipe_ns = node_gap_ns + delivery_ns. Delivery includes both directions and scheduling.");
  }
  console.table(effects);
  if (tails.length) console.table(tails);
  if (steady.length) {
    console.log("Calls 3–63 per worker (ns). loop_idle_ns overlaps the wire interval.");
    console.table(steady);
  }
  if (reports.length) {
    console.log("Node report on calls 3–63 (ns). strict_decode_ns includes both envelope and report decoding.");
    console.table(reports);
  }
  if (rotations.length) console.table(rotations);
  if (loops.length) {
    console.log("Node windows on calls 3–63 ranked by wall time (ns). CPU in 1 µs ticks. Idle overlaps worker time.");
    console.table(loops);
  }
}

async function run(reverse, invocations, loopPhases, returnPhases, resumePhases) {
  const { measure, measureInvocations } = await import("./measure.mjs");
  const configuration = { pairs: 1024, warmup: 128, reverse, dispatchPhases: true, ...(returnPhases && { returnPhases }),
    ...(resumePhases && { resumePhases }),
    ...(invocations ? { invocations, nodePhases: true, reportPhases: true, rotationPhases: true, hostPhases: true } : {}),
    ...(invocations && (loopPhases ? { loopPhases } : { deliveryPhases: true })) };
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
  const returnPhases = args[0] === "--returns";
  if (returnPhases) args.shift();
  const resumePhases = returnPhases && args[0] === "--resume";
  if (resumePhases) args.shift();
  const invocations = !returnPhases && args[0] === "--invocations";
  if (invocations) args.shift();
  const loopPhases = invocations && args[0] === "--loop";
  if (loopPhases) args.shift();
  if (!args.length || (args.length === 1 && args[0] === "--reverse")) await run(Boolean(args.length), invocations, loopPhases, returnPhases, resumePhases);
  else if (!invocations && !returnPhases && args[0] === "--verify" && args.length > 1) report(args.slice(1));
  else throw new Error("Usage: node benchmarks/effect-exchange/run.mjs [--returns [--resume] | --invocations [--loop]] [--reverse] | --verify DIR ...");
}
