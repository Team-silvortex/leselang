// Compare two built Node SDKs on one Consumer. By default they share a worker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { publicationFixture, root, runConsumer, verifiedObservations } from "../scripts/registered-gui-consumers.mjs";
import { distribution, readTimings } from "./registered-gui-stats.mjs";
import { readWorkerPhases, summarizeWorkerPhases } from "./worker-phases.mjs";

const usage = "node benchmarks/compare-node-worker.mjs WORKER BEFORE_SDK AFTER_SDK [--baseline-worker PATH] [--mode control|profile] [--reverse] [--samples 30] [--warmup 3]";
const { positionals, values } = parseArgs({ allowPositionals: true, options: {
  mode: { type: "string", default: "control" }, reverse: { type: "boolean", default: false },
  samples: { type: "string", default: "30" }, warmup: { type: "string", default: "3" },
  "baseline-worker": { type: "string" },
  help: { type: "boolean", short: "h" },
} });
if (values.help) {
  console.log(usage);
  process.exit(0);
}
assert.equal(positionals.length, 3, usage);
assert.ok(["control", "profile"].includes(values.mode), usage);
function count(key, min, max) {
  const n = Number(values[key]);
  assert.ok(/^\d+$/.test(values[key]) && Number.isSafeInteger(n) && n >= min && n <= max, usage);
  return n;
}
const samples = count("samples", 1, 500);
const warmup = count("warmup", 0, 100);
const [worker, before, after] = await Promise.all(positionals.map(path => realpath(resolve(path))));
const baselineWorker = values["baseline-worker"] ? await realpath(values["baseline-worker"]) : worker;
const fixture = JSON.parse(await readFile(publicationFixture, "utf8"));
const expected = new Map(fixture.cases.map(c => [c.id, c.expected]));
assert.ok(fixture.version === 1 && expected.size === fixture.cases.length && expected.size > 0);
for (const key of ["program", "read_draft", "read_publication"]) {
  fixture[key] = resolve(dirname(publicationFixture), fixture[key]);
}

const parent = join(root, "target/benchmarks");
await mkdir(parent, { recursive: true });
const output = await mkdtemp(join(parent, "node-worker-pairs."));
const scratch = await mkdtemp(join(output, "applications."));
const workload = join(scratch, "workload.json");
const consumer = join(root, "consumer/javascript/agent/registered-gui.mjs");
const flag = values.mode === "profile" ? "--profile-registered-gui" : "--benchmark-registered-gui";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

// The Consumer imports only Node builtins and @leselang/bridge{,/node}.
// Snapshot each built package so its module graph stays fixed across pairs.
async function stage(directory, sdk) {
  const pkg = join(directory, "node_modules/@leselang/bridge");
  await mkdir(pkg, { recursive: true });
  await copyFile(join(sdk, "package.json"), join(pkg, "package.json"));
  await cp(join(sdk, "dist"), join(pkg, "dist"), { recursive: true });
  const script = join(directory, "registered-gui.mjs");
  await copyFile(consumer, script);
  const files = (await readdir(join(pkg, "dist"), { recursive: true })).filter(f => f.endsWith(".js")).sort();
  assert.ok(files.length > 0, "expected built SDK modules");
  const digest = createHash("sha256");
  for (const name of ["package.json", ...files.map(f => "dist/" + f.replaceAll("\\", "/"))]) {
    digest.update(name + "\0").update(await readFile(join(pkg, name))).update("\0");
  }
  return { script, sha256: digest.digest("hex") };
}

try {
  const builds = {
    before: await stage(join(scratch, "a"), before),
    after: await stage(join(scratch, "b"), after),
  };
  const rows = [];
  for (let i = -warmup; i < samples; i++) {
    const round = i < 0 ? i + warmup : i;
    const first = round % fixture.cases.length;
    const cases = [...fixture.cases.slice(first), ...fixture.cases.slice(0, first)];
    await writeFile(workload, JSON.stringify({ ...fixture, cases }));
    const afterFirst = (round % 2 === 1) !== values.reverse;
    for (const build of afterFirst ? ["after", "before"] : ["before", "after"]) {
      const start = process.hrtime.bigint();
      const selectedWorker = build === "before" ? baselineWorker : worker;
      const stdout = runConsumer(["node", process.execPath, [builds[build].script, flag, selectedWorker, workload]]);
      const wall = Number(process.hrtime.bigint() - start);
      verifiedObservations(stdout, expected, "node");
      const timings = values.mode === "profile" ? readWorkerPhases(stdout, cases, "node", wall)
        : readTimings(stdout, cases.map(c => c.id), "node", wall);
      if (i >= 0) rows.push({ round: i + 1, build, consumer: "node", suite_process_ns: wall, cases: Object.fromEntries(timings) });
    }
  }
  const raw = rows.map(row => JSON.stringify(row) + "\n").join("");
  const beforeRows = rows.filter(r => r.build === "before");
  const afterRows = rows.filter(r => r.build === "after");
  const changes = afterRows.map((r, i) => (r.suite_process_ns / beforeRows[i].suite_process_ns - 1) * 100);
  const results = {
    suite_ns: {
      before: distribution(beforeRows.map(r => r.suite_process_ns)),
      after: distribution(afterRows.map(r => r.suite_process_ns)),
      paired_median_change_pct: distribution(changes).p50,
      faster_pairs: changes.filter(pct => pct < 0).length,
    },
  };
  if (values.mode === "profile") {
    for (const [side, series] of [["before", beforeRows], ["after", afterRows]]) {
      results[side] = summarizeWorkerPhases(series).completed_session_exchanges;
    }
  }
  const inputs = {};
  for (const [name, path] of Object.entries({ fixture: publicationFixture, program: fixture.program,
    read_draft: fixture.read_draft, read_publication: fixture.read_publication, consumer, worker })) {
    inputs[name] = hash(await readFile(path));
  }
  const report = {
    suite: "node-worker-pairs", schema_version: 1, measured_utc: new Date().toISOString(),
    node: process.version, mode: values.mode, samples, warmup, reversed: values.reverse,
    inputs_sha256: inputs, sdk_sha256: { before: builds.before.sha256, after: builds.after.sha256 },
    samples_sha256: hash(raw), results,
  };
  if (baselineWorker !== worker) inputs.baseline_worker = hash(await readFile(baselineWorker));
  await writeFile(join(output, "samples.ndjson"), raw);
  await writeFile(join(output, "summary.json"), JSON.stringify(report, null, 2) + "\n");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
console.log(output);
