import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { validate } from "../dist/semantics/catalog.js";
import { decode } from "../dist/semantics/json.js";
import { generate } from "../dist/semantics/source.js";

const fixture = name => readFileSync(new URL(`../../../fixtures/host-semantics/${name}`, import.meta.url), "utf8");

test("first source generation inspects each step's bindings at most once", () => {
  const catalog = validate(decode(fixture("tauri-article-semantics-v3.json"), 256 * 1024));
  const task = catalog.tasks.get("publish_article");
  const visits = task.steps.map(() => 0);
  // Count full traversals of each already-admitted step while selecting helper captures.
  const steps = task.steps.map((step, i) => new Proxy(step, {
    ownKeys(target) { visits[i]++; return Reflect.ownKeys(target); },
  }));
  assert.equal(generate(catalog, { ...task, steps }), fixture("tauri-article-publish.lese"));
  assert.ok(Math.max(...visits) <= 1, `step visits: ${visits.join(", ")}`);
});
