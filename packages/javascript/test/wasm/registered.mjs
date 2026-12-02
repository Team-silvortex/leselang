import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { AgentSession, createRegisteredAgentHost, createSemanticProvider, prepareSemanticCatalog } from "@leselang/bridge";
import { createWasmTransport } from "@leselang/bridge/wasm";
import { createArticleApplication } from "../../../../consumer/javascript/agent/multi-input-application.mjs";

const root = new URL("../../../../", import.meta.url);
const wasm = new URL("target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm", root);
const module = await WebAssembly.compile(await readFile(wasm));
const fixture = new URL("fixtures/host-semantics/multi-input-semantics-v3.json", root);
const { semantics } = JSON.parse(await readFile(fixture, "utf8"));
const signal = new AbortController().signal;

test("the Wasm module supplies the operations an application can declare", () => {
  const invalid = structuredClone(semantics);
  invalid.operations.push({ operation: "app.unknown", summary: "Absent from Rust.", effect: "read", completion: "value" });
  assert.throws(() => createWasmTransport(module, { semantics: invalid }), /semantic operation reference/);
});

test("Wasm re-admits the chosen task and arguments before the first request", async () => {
  const transport = createWasmTransport(module, { semantics });
  const catalog = prepareSemanticCatalog(await transport.describe(signal));
  const { plan } = catalog.prepare("read_content", {});
  const scope = { window: "article", epoch: "one", session: "run_1" };
  const run = { ...plan, scope, onRequest() { assert.fail("unadmitted program reached the application"); } };
  await assert.rejects(transport.execute({ ...run, task: undefined }, signal), /undeclared_plan/);
  await assert.rejects(transport.execute({ ...run, task: "unknown" }, signal), /undeclared task/);
  await assert.rejects(transport.execute({ ...run, task: "read_title" }, signal), /undeclared_plan/);
  await assert.rejects(transport.execute({ ...run, arguments: { content: "extra" } }, signal), /invalid_semantics/);
  transport.close(scope);
});

test("one Wasm host executes both named article inputs and reads their independent values", async () => {
  const application = createArticleApplication();
  const host = createRegisteredAgentHost({ application, transport: createWasmTransport(module, { semantics }),
    window: "article", epoch: "publication", executionReports: "v1",
    observations: { before: "objects_before", after: "objects_after" } });
  const session = new AgentSession({ host, provider: createSemanticProvider() });
  const args = { title: '标题 "A" ✓', content: "a separate argument" };
  try {
    const publish = await session.submit(`task publish_article:${JSON.stringify(args)}`);
    assert.equal(publish.status, "verified", publish.error);
    assert.equal(JSON.parse(publish.report).effects, 12);
    assert.deepEqual({ ...publish.plan.arguments }, args);
    for (const [name, expected] of Object.entries(args)) {
      const read = await session.submit(`task read_${name}`);
      assert.equal(read.status, "verified", read.error);
      assert.deepEqual(JSON.parse(read.report).result, { type: "string", value: expected });
    }
    assert.deepEqual(application.snapshot(), { ...args, savedTitle: args.title, savedContent: args.content,
      publishes: 1, otherClicks: 0 });
  } finally { host.close(); }
});
