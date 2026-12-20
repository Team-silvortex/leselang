// Compare identical registered tasks with only the directory subscription changed.
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { distribution } from "./registered-gui-stats.mjs";
import { createHostDirectory } from "../consumer/javascript/agent/directory/directory.mjs";
import { startApplication } from "../consumer/javascript/agent/directory/process.mjs";
import { prepareSave } from "../consumer/javascript/agent/directory/transfer.mjs";

const { values } = parseArgs({ options: {
  warmup: { type: "string", default: "6" },
  samples: { type: "string", default: "30" },
} });
const warmup = Number(values.warmup), samples = Number(values.samples);
assert.ok(Number.isInteger(warmup) && warmup >= 0 && warmup <= 100);
assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 500);
const orders = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0], [0, 2, 1], [1, 0, 2]];
const applications = [];

async function group(level, events, runtime) {
  let total = 0, native = 0;
  const directory = createHostDirectory({ log: level !== "off" && {
    minLevel: level, sink(row) { total++; if (row.runtime) native++; },
  } });
  const approvals = new Map();
  let editor;
  for (const name of ["catalog", "service", "editor"]) {
    const app = await startApplication(directory, name);
    applications.push(app);
    if (name === "editor") editor = app;
    const ref = directory.agent.resolve({ instance: app.instance });
    approvals.set(app.instance, app.grant(ref, name === "editor" ? "save_draft" : "inspect"));
  }
  const samples_ms = [];
  return {
    async run(measure) {
      const before = total, initial = native;
      const start = performance.now();
      const report = await prepareSave(directory.agent, approvals).run();
      const elapsed = performance.now() - start;
      assert.equal(report.status, "verified");
      assert.deepEqual(report.steps.map(step => step.effects), [2, 2, 10]);
      assert.equal(total - before, events);
      assert.equal(native - initial, runtime);
      if (measure) samples_ms.push(elapsed);
    },
    async report() {
      const { saved, saves, edits } = await editor.snapshot();
      assert.equal(saved, "document-7");
      assert.equal(saves, warmup + samples);
      assert.equal(edits, saves);
      assert.equal(samples_ms.length, samples);
      return { level, events, runtime, saves, ...distribution(samples_ms), samples_ms };
    },
  };
}

try {
  const groups = [await group("off", 0, 0), await group("info", 14, 6), await group("debug", 76, 62)];
  for (const [rounds, measure] of [[warmup, false], [samples, true]]) {
    for (let i = 0; i < rounds; i++) {
      for (const index of orders[i % orders.length]) await groups[index].run(measure);
    }
  }
  const runs = await Promise.all(groups.map(g => g.report()));
  console.log(JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
    unit: "ms", warmup, samples, runs }, null, 2));
} finally {
  await Promise.all(applications.map(app => app.close()));
}
