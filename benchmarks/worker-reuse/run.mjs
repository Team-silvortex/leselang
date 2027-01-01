import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inventoryMetadata, sampleArchive, sha } from "./archive.mjs";
import { pairedOrder, pairedTurn, validBurst } from "./order.mjs";
import { root, runtimePaths } from "../../scripts/consumer-observations.mjs";
import { distribution } from "../registered-gui-stats.mjs";

const suite = "worker-reuse";
const sum = numbers => numbers.reduce((a, b) => a + b, 0);
const times = numbers => ({ ...distribution(numbers), mean: sum(numbers) / numbers.length });

function compare(rows, a, b, compilationFields, timeDecode) {
  const before = a + "_ns", after = b + "_ns";
  const result = {
    pairs: rows.length,
    [a + "_spawns"]: sum(rows.map(row => row[a + "_spawns"])),
    [b + "_spawns"]: sum(rows.map(row => row[b + "_spawns"])),
    [before]: times(rows.map(row => row[before])),
    [after]: times(rows.map(row => row[after])),
    paired_change_pct: distribution(rows.map(r => 100 * (r[after] - r[before]) / r[before])).p50,
  };
  for (const key of compilationFields) {
    const compiled = rows.filter(r => r[key] === "compiled").length;
    result[key] = { compiled, reused: rows.length - compiled };
  }
  if (timeDecode) {
    const left = rows.map(row => sum(row.before_decode_ns));
    const right = rows.map(row => sum(row.after_decode_ns));
    result.decode = { before_ns: times(left), after_ns: times(right),
      paired_change_pct: distribution(left.map((ns, i) => 100 * (right[i] - ns) / ns)).p50 };
  }
  return result;
}

export function summarize(raw, pairs, comparison, reverse, timeDecode) {
  return results(raw, { pairs, comparison, reverse, timeDecode });
}

function results(raw, { pairs, comparison = "lifetime", reverse = false, timeDecode = false, order, burst }) {
  assert.ok(["sdk", "sdk-v2", "workers", "workers-v2", "lifetime", "compilation", "alternating"].includes(comparison));
  assert.ok(typeof timeDecode === "boolean" && (!timeDecode || comparison.startsWith("sdk")));
  const lifetime = comparison === "lifetime";
  const alternating = comparison === "alternating";
  const compilation = comparison === "compilation" || alternating;
  // An absent order identifies the original per-call alternation in old archives.
  if (burst !== undefined) assert.ok(alternating && validBurst(burst) && order === pairedOrder);
  else assert.ok(order === undefined || (order === pairedOrder && !lifetime && !compilation));
  const compilationFields = compilation ? ["compilation"] :
    comparison.endsWith("-v2") ? ["before_compilation", "after_compilation"] : [];
  assert.ok(typeof reverse === "boolean" && (!reverse || compilation));
  const [a, b] = lifetime ? ["default", "sequential"] : compilation ? ["v1", "v2"] : ["before", "after"];
  assert.ok(Number.isSafeInteger(pairs) && pairs >= 20 && pairs % 2 === 0);
  const results = {};
  for (const [index, task] of ["read_stock", "reserve_stock"].entries()) {
    const { cold, sustained } = lifetime ? raw[task] : { sustained: raw[task] };
    for (const rows of lifetime ? [cold, sustained] : [sustained]) {
      assert.equal(rows.length, pairs);
      for (const [i, row] of rows.entries()) {
        // Reconstruct the shared worker slot from the per-task index,
        // independently of the scheduler. The last burst may be shorter.
        const start = i - i % (burst ?? 1);
        const width = Math.min(burst ?? 1, pairs - start);
        const second = index !== Number(reverse);
        const position = alternating ? start + i + (second ? width : 0) : i;
        assert.equal(row.pair, position);
        const turn = order === pairedOrder ? pairedTurn(position, alternating ? 0 : index)
          : i + index + Number(reverse && !alternating);
        assert.equal(row.first, turn % 2 ? b : a);
        assert.ok([row[a + "_ns"], row[b + "_ns"]].every(ns => Number.isSafeInteger(ns) && ns > 0));
        const launch = Number(rows === cold || position % 64 === 0);
        assert.equal(row[a + "_spawns"], lifetime ? 1 : launch);
        assert.equal(row[b + "_spawns"], launch);
        if (timeDecode) {
          for (const key of [a, b]) {
            const durations = row[key + "_decode_ns"];
            assert.equal(durations.length, index + 1);
            assert.ok(durations.every(n => Number.isSafeInteger(n) && n > 0));
            assert.ok(sum(durations) <= row[key + "_ns"]);
          }
        }
        const switched = alternating && i === start;
        for (const key of compilationFields) assert.equal(row[key], launch || switched ? "compiled" : "reused");
      }
    }
    const report = rows => rows.length ? compare(rows, a, b, compilationFields, timeDecode) : null;
    const reused = sustained.filter(row => !row[b + "_spawns"]);
    results[task] = { ...(lifetime ? { cold: report(cold) } : {}), sustained: report(sustained), reused: report(reused) };
    if (burst !== undefined) {
      results[task].by_compilation = {
        launch: report(sustained.filter(row => row.v2_spawns)),
        warm_compile: report(reused.filter(row => row.compilation === "compiled")),
        warm_hit: report(reused.filter(row => row.compilation === "reused")),
      };
    }
  }
  return results;
}

export const { archive, verify } = sampleArchive(suite, results);

function verifyDirectory(dir) {
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
  verify(summary, readFileSync(join(dir, "samples.json.br")));
  console.log("Verified worker reuse samples and summary:", dir);
}

async function install(dir, tarball, timeDecode) {
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ private: true, type: "module" }));
  execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-fund", "--no-audit",
    "--cache", join(dir, "cache"), resolve(tarball)], { cwd: dir });
  // The generated module imports its own installed registry by package name.
  for (const file of ["bindings.mjs", "interface.json", "catalog.json"]) {
    cpSync(join(root, "consumer/javascript/agent/generated", file), join(dir, file));
  }
  const entry = join(dir, "app.mjs");
  writeFileSync(entry, 'export { createNodeTaskHost } from "@leselang/bridge/node";\n' +
    (timeDecode ? 'export { exchangeProbe } from "./node_modules/@leselang/bridge/dist/node/transport.js";\n' : '') +
    'export { bindOperations, descriptor } from "./bindings.mjs";\n');
  return import(pathToFileURL(entry));
}

async function compareInstalled(before, after, option, { timeDecode = false, alternating = false, burst }) {
  const dir = mkdtempSync(join(tmpdir(), "lese-sdk-pair-"));
  try {
    const digest = sha(readFileSync(before));
    const sdk = await install(join(dir, "before"), before, timeDecode);
    if (after === undefined) {
      await run({ v1: sdk, v2: sdk, alternating, burst }, { sdk_tgz: digest }, option === "--reverse");
    } else {
      const hashes = { before_tgz: digest, after_tgz: sha(readFileSync(after)) };
      await run({ before: sdk, after: await install(join(dir, "after"), after, timeDecode),
        sequentialV2: option === "--sequential-v2", timeDecode }, hashes);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function compareWorkers(before, after, sequentialV2, pairs = 1024, warmup = 128) {
  const workers = { before: resolve(before), after: resolve(after) };
  const configuration = { pairs, warmup, comparison: sequentialV2 ? "workers-v2" : "workers", order: pairedOrder };
  const metadata = inventoryMetadata(workers.before, configuration);
  const { worker: before_worker, ...shared } = metadata.sha256;
  metadata.sha256 = { before_worker, after_worker: sha(readFileSync(workers.after)), ...shared };
  const { measureWorkers } = await import("./measure.mjs");
  return archive(await measureWorkers(workers, pairs, warmup, sequentialV2), metadata);
}

async function run(sdks, hashes, reverse = false) {
  const { measure } = await import("./measure.mjs");
  const configuration = sdks ? { pairs: 1024, warmup: 128,
    ...(sdks.timeDecode ? { timeDecode: true } : {}),
    ...(sdks.burst ? { burst: sdks.burst, order: pairedOrder } : {}),
    ...(sdks.v2 ? { comparison: sdks.alternating ? "alternating" : "compilation", reverse }
      : { comparison: sdks.sequentialV2 ? "sdk-v2" : "sdk", order: pairedOrder })
  } : { pairs: 100, warmup: 20 };
  const { worker } = runtimePaths(true);
  const metadata = inventoryMetadata(worker, configuration, hashes);
  const raw = await measure(worker, configuration.pairs, configuration.warmup, sdks, reverse);
  save(archive(raw, metadata));
}

function save({ summary, compressed }) {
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
  const timeDecode = args[0] === "--compare-sdk" && args.length > 3 && args.at(-1) === "--time-decode";
  if (timeDecode) args.pop();
  let burst;
  if (args[0] === "--compare-alternating" && args[2] === "--burst" &&
    validBurst(Number(args[3])) && String(Number(args[3])) === args[3]) {
    burst = Number(args[3]);
    args.splice(2, 2);
  }
  if (!args.length) await run();
  else if (args.length === 2 && args[0] === "--verify") verifyDirectory(args[1]);
  else if (["--compare-sdk", "--compare-workers"].includes(args[0]) &&
    (args.length === 3 || (args.length === 4 && args[3] === "--sequential-v2"))) {
    if (args[0] === "--compare-workers") save(await compareWorkers(args[1], args[2], args[3] === "--sequential-v2"));
    else await compareInstalled(args[1], args[2], args[3], { timeDecode });
  } else if (["--compare-compilation", "--compare-alternating"].includes(args[0]) &&
    (args.length === 2 || (args.length === 3 && args[2] === "--reverse"))) {
    await compareInstalled(args[1], undefined, args[2], { alternating: args[0] === "--compare-alternating", burst });
  } else throw new Error("Usage: node benchmarks/worker-reuse/run.mjs " +
    "[--verify DIRECTORY | --compare-sdk BEFORE.tgz AFTER.tgz [--sequential-v2] [--time-decode] | " +
    "--compare-workers BEFORE AFTER [--sequential-v2] | --compare-compilation SDK.tgz [--reverse] | " +
    "--compare-alternating SDK.tgz [--burst 1..32] [--reverse]]");
}
