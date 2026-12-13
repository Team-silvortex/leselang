import assert from "node:assert/strict";
import test from "node:test";
import { proposal } from "../dist/agent/data.js";
import * as operations from "../dist/operations/index.js";

function fixture() {
  return {
    schema_version: 1, profile: "lese.interface",
    operations: [
      { name: "archive.find", parameters: { title: "string", language: "string" }, result: "integer",
        capability: "archive.read", effect: "read" },
      { name: "archive.mark", parameters: { key: "integer" }, result: "boolean",
        capability: "archive.write", effect: "write" },
      { name: "archive.count", parameters: {}, result: "integer", capability: "archive.read", effect: "read" },
    ],
    tasks: [
      { id: "mark", summary: "Mark a translation", steps: ["archive.find", "archive.mark"] },
      { id: "count", summary: "Count translations", steps: ["archive.count"] },
    ],
  };
}

test("a portable interface derives a fixed typed plan and a data-only task catalog", () => {
  assert.equal(typeof operations.prepareOperationInterface, "function");
  const input = fixture();
  const prepared = operations.prepareOperationInterface(JSON.stringify(input));
  assert.deepEqual(JSON.parse(JSON.stringify(prepared.catalog)), {
    schema_version: 1, profile: "lese.tasks",
    tasks: [
      { ...input.tasks[0], parameters: input.operations[0].parameters, result: "boolean",
        capabilities: ["archive.read", "archive.write"], effect: "write" },
      { ...input.tasks[1], parameters: {}, result: "integer", capabilities: ["archive.read"], effect: "read" },
    ],
  });
  const args = { language: "中文", title: 'text")\nfn other() = false' };
  const plan = prepared.prepare("mark", args);
  assert.deepEqual({ ...plan.arguments }, args);
  assert.equal(plan.inputMode, "named_strings");
  assert.equal(plan.source, "fn main(language: string, title: string) = bind(_lese_0: archive.find(language: language, title: title), body: archive.mark(key: _lese_0))");
  assert.equal(prepared.prepare("count", {}).source, "fn main() = archive.count()");
  args.language = "later";
  assert.equal(plan.arguments.language, "中文");
  assert.throws(() => { prepared.catalog.tasks[0].steps[0] = "archive.mark"; });
  assert.throws(() => { prepared.operations[0].parameters.title = "none"; });
});

test("repeated task preparation scans only fresh inputs and owns them once", () => {
  const api = operations.prepareOperationInterface(fixture());
  const args = { title: "first", language: "中文" };
  const first = api.prepare("mark", args);
  args.title = "second";
  const charCodeAt = String.prototype.charCodeAt, ownKeys = Reflect.ownKeys;
  let scans = 0, copies = 0, next;
  try {
    // Count work on this plan only, without a wall-clock threshold.
    String.prototype.charCodeAt = function (index) {
      if (this === first.summary || this === first.source) scans++;
      return charCodeAt.call(this, index);
    };
    Reflect.ownKeys = value => {
      const keys = ownKeys(value);
      if (keys.includes("language")) copies++;
      return keys;
    };
    next = proposal(api.prepare("mark", args));
  } finally {
    String.prototype.charCodeAt = charCodeAt;
    Reflect.ownKeys = ownKeys;
  }
  assert.deepEqual({ scans, copies }, { scans: 0, copies: 1 });
  assert.notEqual(next, first);
  assert.notEqual(next.arguments, first.arguments);
  assert.ok(Object.isFrozen(next) && Object.isFrozen(next.arguments));
  assert.equal(Object.getPrototypeOf(next.arguments), null);
  args.title = "third";
  assert.equal(first.arguments.title, "first");
  assert.equal(next.arguments.title, "second");
  assert.equal(proposal(next), next);
});

test("prepared tasks recheck exact fields and UTF-8 budgets even after a valid call", () => {
  const input = fixture();
  input.operations[0].parameters = { a: "string", b: "string", c: "string", d: "string", e: "string" };
  const api = operations.prepareOperationInterface(input);
  const full = "🌿".repeat(1024);
  const args = { a: full, b: full, c: full, d: full, e: "" };
  const first = api.prepare("mark", args);
  args.e = "a";
  assert.throws(() => api.prepare("mark", args), /invalid_plan_arguments/);
  args.e = "";
  for (const invalid of [full + "x", "\ud800", "\udc00", "\0", null]) {
    args.a = invalid;
    assert.throws(() => api.prepare("mark", args), /invalid_plan_text/);
  }
  assert.equal(first.arguments.a, full);
  assert.throws(() => api.prepare("count", { [Symbol()]: true }), /invalid_agent_record/);
  assert.throws(() => api.prepare("count", Object.defineProperty({}, "hidden", { value: "" })), /invalid_agent_record/);
  const empty = api.prepare("count", {});
  assert.ok(Object.isFrozen(empty.arguments));
  assert.notEqual(api.prepare("count", {}), empty);
});

test("invalid, ambiguous or uncomposable declarations cannot yield a plan", () => {
  const prepare = operations.prepareOperationInterface;
  assert.equal(typeof prepare, "function");
  const raw = JSON.stringify(fixture());
  assert.throws(() => prepare(raw.replace('"profile":', '"profile":"lese.interface","profile":')));
  for (const mutate of [
    d => d.schema_version = 2, d => d.profile = "lese.operations", d => d.grants = [],
    d => d.tasks = [], d => d.operations = [], d => d.tasks[1].id = "mark",
    d => d.operations[1].name = "archive.find", d => d.operations[0].effect = "delete",
    d => d.operations[0].result = "u32", d => d.operations[0].capability = "write",
    d => d.operations[0].name = "archive.fn", d => d.operations[0].parameters.body = "string",
    d => d.operations[0].parameters = { bad: "integer" }, d => d.tasks[1].steps = ["archive.mark"],
    d => d.tasks[0].steps = ["archive.missing"], d => d.tasks[0].steps = ["archive.find", "archive.count"],
    d => d.operations[1].parameters.key = "string", d => d.tasks[0].summary = "中".repeat(342),
    d => d.tasks[0].summary = " \t\n", d => d.tasks[0].summary = "read\0",
    d => d.tasks[0].source = "fn main() = false", d => d.tasks[0].steps = [],
    d => d.tasks[0].id = "_lese_0", d => d.tasks[0].steps = ["archive.count", "archive.mark", "archive.mark"],
  ]) {
    const data = fixture();
    mutate(data);
    assert.throws(() => prepare(data), String(mutate));
  }
});

test("only declared tasks and exact named strings can reach an interface plan", () => {
  const input = fixture();
  const api = operations.prepareOperationInterface(input);
  input.tasks[0].steps.length = 0;
  assert.throws(() => api.prepare("archive.mark", {}));
  for (const args of [{}, { language: "fr" }, { language: "fr", title: 2 }, { language: "fr", title: "t", extra: "" },
    { language: "t", title: "\0" }, { language: "fr", title: "x".repeat(4097) }]) {
    assert.throws(() => api.prepare("mark", args));
  }
  let reads = 0;
  assert.throws(() => api.prepare("mark", { get title() { reads++; return ""; }, language: "en" }));
  assert.equal(reads, 0);
  assert.equal(api.prepare("mark", { language: "en", title: "t" }).task, "mark");
});
