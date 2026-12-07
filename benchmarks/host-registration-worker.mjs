// Run the shared two-Effect meter through two Release workers and the same installed SDK.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { distribution } from "./registered-gui-stats.mjs";

const usage = "node benchmarks/host-registration-worker.mjs BEFORE_WORKER AFTER_WORKER [--pairs 60] [--warmup 8]";
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  pairs: { type: "string", default: "60" }, warmup: { type: "string", default: "8" },
} });
assert.equal(positionals.length, 2, usage);
function countOption(name, minimum, maximum) {
  const value = Number(values[name]);
  assert.ok(/^\d+$/.test(values[name]) && value >= minimum && value <= maximum, `invalid --${name}: ${usage}`);
  return value;
}
const rounds = countOption("pairs", 1, 500);
const warmup = countOption("warmup", 0, 100);
const [before, after] = positionals.map(path => resolve(path));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const binaries = { before: hash(await readFile(before)), after: hash(await readFile(after)) };

// Resolve the Consumer's installed package through the same public ESM exports it uses.
const sdk = new URL("../consumer/javascript/node_modules/@leselang/bridge/", import.meta.url);
const pkg = JSON.parse(await readFile(new URL("package.json", sdk), "utf8"));
const { createNodeOperationHost } = await import(new URL(pkg.exports["./node"].import, sdk));
const { createOperationRegistry } = await import(new URL(pkg.exports["./operations"].import, sdk));
const fixtureText = await readFile(new URL("../fixtures/application-operations/two-effects.json", import.meta.url), "utf8");
const fixture = JSON.parse(fixtureText);
const plan = { source: fixture.source, arguments: fixture.arguments, summary: "Increment and read the meter" };
const metrics = ["compile_ns", "end_to_end_ns"];
const sizes = [25, 32];

async function measure(executable, operations, metric) {
  let balance = 9_007_199_254_740_992n, writes = 0, reads = 0;
  const declarations = Array.from({ length: operations - 2 }, (_, index) => ({
    name: `meter.info${index}`, parameters: { id: "string" }, result: "optional_string", capability: "meter.read",
    handle() { throw new Error("unexpected operation"); },
  }));
  declarations.push({ ...fixture.operations[0], handle({ amount }, context) {
    context.commit(() => { balance += amount; writes++; });
    return balance;
  } }, { ...fixture.operations[1], handle() { reads++; return balance; } });

  // Ordinary wall time covers SDK registration, the fresh worker, both Effects and host verification.
  const signal = new AbortController().signal;
  const start = process.hrtime.bigint();
  const host = createNodeOperationHost({ executable, registry: createOperationRegistry(declarations),
    profile: "lese.operations", grants: () => fixture.grants,
    verify: ({ report }) => writes === 1 && reads === 1 && report.result.value === String(balance),
  });
  try {
    let profile;
    const raw = metric === "compile_ns" ? await host.executeProfiled(plan, signal, sample => { profile = sample; })
      : await host.execute(plan, signal);
    const verified = await host.verify(raw, plan, signal);
    const wall = Number(process.hrtime.bigint() - start);
    assert.equal(verified, true);
    const { effects, result, fuel_remaining } = JSON.parse(raw);
    assert.deepEqual({ effects, result, fuel_remaining }, fixture.expected);
    assert.deepEqual([writes, reads, String(balance)], [1, 1, fixture.expected.result.value]);
    if (metric === "end_to_end_ns") return wall;
    const worker = profile.worker_profile;
    assert.deepEqual([profile.request_count, worker.exchange_count, worker.effects_accepted], [2, 2, 2]);
    assert.ok(Number.isSafeInteger(worker.compile_ns) && worker.compile_ns > 0);
    return worker.compile_ns;
  } finally {
    host.close();
  }
}

const pairs = [];
for (let round = -warmup; round < rounds; round++) {
  const afterFirst = round % 2 !== 0;
  for (const operations of afterFirst ? sizes.toReversed() : sizes) {
    for (const metric of afterFirst ? metrics.toReversed() : metrics) {
      const first = await measure(afterFirst ? after : before, operations, metric);
      const second = await measure(afterFirst ? before : after, operations, metric);
      if (round >= 0) pairs.push({ round: round + 1, after_first: afterFirst, operations, metric,
        before: afterFirst ? second : first, after: afterFirst ? first : second });
    }
  }
}
const results = sizes.flatMap(operations => metrics.map(metric => {
  const selected = pairs.filter(pair => pair.operations === operations && pair.metric === metric);
  const changes = selected.map(pair => (pair.after / pair.before - 1) * 100);
  return { operations, metric, before_p50: distribution(selected.map(pair => pair.before)).p50,
    after_p50: distribution(selected.map(pair => pair.after)).p50, paired_change_pct: distribution(changes).p50,
    faster_pairs: changes.filter(change => change < 0).length };
}));
console.log(JSON.stringify({ suite: "host-registration-worker", schema_version: 1, node: process.version,
  platform: process.platform, arch: process.arch, cpu: cpus()[0].model, sdk_version: pkg.version,
  binaries_sha256: binaries, fixture_sha256: hash(fixtureText), rounds, warmup, results, pairs }));
