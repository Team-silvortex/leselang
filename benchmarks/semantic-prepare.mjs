import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { distribution } from "./registered-gui-stats.mjs";

const fixture = name => readFile(new URL(`../fixtures/host-semantics/${name}`, import.meta.url), "utf8");
const [raw, golden] = await Promise.all([fixture("tauri-article-semantics-v3.json"), fixture("tauri-article-publish.lese")]);
const checks = ["title_input", "content_input", "saved_title", "saved_content", "published_once", "other_unchanged"];
const warmupRounds = 2, rounds = 16, runs = 32;

function argumentsFor(sequence) {
  return { title: `Article ${sequence}`, content: `草稿 ✓ ${sequence}` };
}

function batch(build, mode, round) {
  const catalogs = Array.from({ length: runs }, () => mode === "first" ? build.admit(raw) : build.warmCatalog);
  const inputs = Array.from({ length: runs }, (_, i) => argumentsFor(round * runs + i));
  const prepared = new Array(runs);
  const start = process.hrtime.bigint();
  for (let i = 0; i < runs; i++) prepared[i] = catalogs[i].prepare("publish_article", inputs[i]);
  const elapsed = process.hrtime.bigint() - start;

  for (let i = 0; i < runs; i++) {
    const { plan, expectedEffects, checks: actualChecks } = prepared[i];
    inputs[i].title = inputs[i].content = "Edited by caller";
    const expected = argumentsFor(round * runs + i);
    assert.equal(plan.arguments.title, expected.title);
    assert.equal(plan.arguments.content, expected.content);
    assert.equal(plan.source, golden);
    assert.equal(expectedEffects, 12);
    assert.deepEqual(actualChecks, checks);
  }
  return Number(elapsed) / runs;
}

const entries = process.argv.slice(2);
assert.ok(entries.length <= 2, "Supply up to two compiled SDK index.js paths");
if (!entries.length) entries.push(fileURLToPath(new URL("../packages/javascript/dist/index.js", import.meta.url)));
const builds = [];
for (const entry of entries) {
  const { prepareSemanticCatalog: admit } = await import(pathToFileURL(resolve(entry)).href);
  const warmCatalog = admit(raw);
  warmCatalog.prepare("publish_article", argumentsFor(-1));
  builds.push({ entry, admit, warmCatalog, samples: { first: [], repeat: [] } });
}

for (let round = 0; round < warmupRounds + rounds; round++) {
  for (const mode of round % 2 ? ["repeat", "first"] : ["first", "repeat"]) {
    for (const build of round % 2 ? [...builds].reverse() : builds) {
      const ns = batch(build, mode, round);
      if (round >= warmupRounds) build.samples[mode].push(ns);
    }
  }
}
for (const { entry, samples } of builds) {
  for (const [mode, values] of Object.entries(samples)) {
    console.log(JSON.stringify({ entry, mode, task: "publish_article", node: process.version,
      warmup_rounds: warmupRounds, rounds, runs_per_round: runs, ns_per_prepare: distribution(values), batch_ns_per_prepare: values }));
  }
}
