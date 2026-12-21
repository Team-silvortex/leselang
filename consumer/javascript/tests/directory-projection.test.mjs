import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRegisteredAgentHost } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { bindParticipant } from "../agent/directory/participant.mjs";
import { createArticleApplication } from "../agent/multi-input-application.mjs";
import { createArticleCatalog } from "../agent/multi-input-catalog.mjs";
import { createStockTasks } from "../agent/stock-tasks.mjs";
import { Stock } from "../agent/stock.mts";
import { worker } from "../agent/worker.mjs";

const raw = name => readFileSync(new URL(`../../../fixtures/${name}.json`, import.meta.url), "utf8");
const fixture = name => JSON.parse(raw(name));
const { projection } = fixture("discovery/v1");

async function connect(t, name, host, object, directory = createHostDirectory()) {
  const participant = await bindParticipant(name, host, object);
  const { agent, join } = directory;
  const member = join(participant.manifest, participant.execute);
  t.after(() => { member.leave(); participant.close(); });
  const [{ reference, tasks }] = agent.discover({ instance: member.instance }).entries;
  return { directory, agent, member, reference, tasks };
}

async function article(t, catalog = createArticleCatalog, options) {
  const application = createArticleApplication(options);
  const host = createRegisteredAgentHost({
    window: "article", epoch: randomUUID(), application, executionReports: "v1",
    transport: createNodeAgentTransport({ executable: worker, catalog, executionReports: "v1" }),
    observations: { before: "objects_before", after: "objects_after" },
  });
  return { ...await connect(t, "editor", host), snapshot: application.snapshot };
}

test("directory preserves both named article inputs and binds reversed arguments by name", async t => {
  const { agent, member, reference, tasks, snapshot } = await article(t);
  const expected = projection.article.find(task => task.id === "publish_article");
  assert.deepEqual(tasks.find(task => task.id === expected.id), expected);
  const { permit } = member.grant(reference, expected.id);
  const publish = args => agent.invoke(reference, expected.id, args, permit);
  const original = snapshot();
  for (const args of [{ title: "only" }, { title: "a", content: "b", extra: "c" }]) {
    assert.deepEqual(await publish(args), { status: "rejected", possiblePartialEffects: false, error: "invalid_arguments" });
  }
  assert.deepEqual(snapshot(), original);
  const content = "正文 ✓", title = "Title";
  const result = await publish({ content, title });
  assert.equal(result.status, "verified");
  assert.equal(result.effects, 12);
  assert.deepEqual(snapshot(), { content, title, savedTitle: title, savedContent: content, publishes: 1, otherClicks: 0 });
});

test("directory classifies article tasks by their declared calls, including reads and guarded writes", async t => {
  const initial = { title: "Title", content: "正文 ✓" };
  const { agent, member, reference, tasks, snapshot } = await article(t, createArticleCatalog, initial);
  assert.deepEqual(tasks, projection.article);
  const before = snapshot();
  for (const [id, effects, value] of [
    ["read_title", 2, initial.title], ["read_content", 2, initial.content], ["check_article", 1],
  ]) {
    const { permit } = member.grant(reference, id);
    const result = await agent.invoke(reference, id, {}, permit);
    assert.equal(result.status, "verified", id);
    assert.equal(result.effects, effects);
    if (value !== undefined) assert.deepEqual(result.result, { type: "string", value });
    else assert.equal(result.result.type, "none");
    assert.deepEqual(snapshot(), before);
  }
});

test("renaming a mixed task to inspect cannot turn it into a read", async t => {
  const { tasks } = await article(t, base => {
    const catalog = JSON.parse(createArticleCatalog(base));
    catalog.semantics.tasks.find(task => task.id === "publish_article").id = "inspect";
    return JSON.stringify(catalog);
  });
  assert.equal(tasks.find(task => task.id === "inspect").effect, "write");
});

test("the directory only lists the GUI tasks offered for the object, including legacy named inputs", async () => {
  const list = async data => (await bindParticipant("editor", { describe: () => data, close() {} })).manifest.objects[0].tasks;
  // This v1 catalog includes integer literals outside Number's exact range.
  assert.deepEqual(await list(raw("host-semantics/tauri-agent-semantics-v1")), [
    { id: "fill_and_save", inputs: ["text"], effect: "write" },
    { id: "save_message", inputs: ["message"], effect: "write" },
    { id: "inspect_controls", inputs: [], effect: "read" },
    { id: "check_controls", inputs: [], effect: "read" },
  ]);
  const data = fixture("host-semantics/javascript-agent-semantics-v2");
  data.semantics.tasks = data.semantics.tasks.filter(task => task.id === "publish_article");
  assert.deepEqual(await list(data), [{ id: "publish_article", inputs: ["text"], effect: "write" }]);
});

test("the directory refuses a missing or conflicting GUI declaration without executing any task", async () => {
  for (const change of [
    ({ operations }) => operations.splice(0, 1),
    ({ operations }) => operations.push({ ...operations[0], effect: "write" }),
    ({ tasks }) => tasks.find(task => task.id === "publish_article").inputs.pop(),
  ]) {
    const data = fixture("host-semantics/multi-input-semantics-v3");
    change(data.semantics);
    let closed = 0;
    const host = { describe: () => JSON.stringify(data), close() { closed++; } };
    await assert.rejects(bindParticipant("editor", host), /invalid_semantics/);
    assert.equal(closed, 1);
  }
});

test("the directory withholds a failed article receipt and leaves the single publication intact", async t => {
  const { agent, member, reference, snapshot } = await article(t, createArticleCatalog, { faultAfterCommit: true });
  const { permit } = member.grant(reference, "publish_article");
  const args = { title: "Title", content: "Content" };
  const result = await agent.invoke(reference, "publish_article", args, permit);
  assert.deepEqual(result, { status: "failed", possiblePartialEffects: true, error: "unconfirmed" });
  assert.deepEqual(snapshot(), { ...args, savedTitle: args.title, savedContent: args.content, publishes: 1, otherClicks: 0 });
});

test("directory exposes generated inventory tasks and keeps authority and readback with the host", async t => {
  let grants = ["stock.read"];
  const calls = [];
  class Ledger extends Stock {
    available() { calls.push("read"); return super.available(); }
    reserve(item) { calls.push("reserve"); return super.reserve(item); }
    remaining(ticket) { calls.push("remaining"); return super.remaining(ticket); }
  }
  const app = createStockTasks({ stock: new Ledger(), grants: () => grants });
  const expected = fixture("host-semantics/stock-tasks-v1");
  assert.deepEqual(JSON.parse(JSON.stringify(app.agent.discover())), expected);
  const { agent, member, reference, tasks } = await connect(t, "stock", app.agent, "ledger");
  assert.equal(reference.object, "ledger");
  assert.deepEqual(tasks, projection.stock);
  assert.deepEqual(calls, []);

  const [read, reserve] = tasks;
  const before = app.snapshot();
  const readGrant = member.grant(reference, read.id);
  const query = () => agent.invoke(reference, read.id, {}, readGrant.permit);
  const first = await query();
  assert.equal(first.status, "verified");
  assert.equal(first.effects, 1);
  assert.deepEqual(first.result, { type: "integer", value: before.available.toString() });
  const item = "备件";
  const write = permit => agent.invoke(reference, reserve.id, { item }, permit);
  assert.equal((await write(readGrant.permit)).error, "permission_denied");
  const { permit } = member.grant(reference, reserve.id);
  assert.equal((await write(permit)).status, "failed");
  assert.deepEqual(calls, ["read"]);
  assert.deepEqual(app.snapshot(), before);

  grants = ["stock.read", "stock.write"];
  const saved = await write(permit);
  assert.equal(saved.status, "verified");
  assert.equal(saved.effects, 2);
  assert.deepEqual(saved.result, { type: "integer", value: "9007199254740998" });
  assert.deepEqual((await query()).result, saved.result);
  assert.deepEqual(calls, ["read", "reserve", "remaining", "read"]);
  assert.deepEqual(app.snapshot(), { available: 9007199254740998n, reservations: [[9007199254740993n, item]] });
});

test("two objects can offer the same task ID with different inputs, effects and grants", async t => {
  const id = "reserve_stock";
  const editor = await article(t, base => {
    const catalog = JSON.parse(createArticleCatalog(base));
    catalog.semantics.tasks.find(task => task.id === "read_title").id = id;
    return JSON.stringify(catalog);
  }, { title: "备件" });
  const app = createStockTasks({ grants: () => ["stock.read", "stock.write"] });
  const { agent, member, reference } = await connect(t, "stock", app.agent, "ledger", editor.directory);
  const rows = agent.discover({ task: id }).entries;
  assert.deepEqual(rows.map(row => row.tasks.find(task => task.id === id)), [
    { id, inputs: [], effect: "read" }, { id, inputs: ["item"], effect: "write" },
  ]);
  assert.throws(() => agent.resolve({ task: id }), /ambiguous/);
  const read = editor.member.grant(editor.reference, id);
  const title = await agent.invoke(editor.reference, id, {}, read.permit);
  assert.equal(title.status, "verified");
  const args = { item: title.result.value };
  assert.equal((await agent.invoke(reference, id, args, read.permit)).error, "permission_denied");
  assert.deepEqual(app.snapshot().reservations, []);
  assert.equal((await agent.invoke(reference, id, args, member.grant(reference, id).permit)).status, "verified");
  assert.deepEqual(app.snapshot().reservations, [[9007199254740993n, "备件"]]);
  assert.equal(editor.snapshot().publishes, 0);
});

for (const committed of [false, true]) {
  const when = committed ? "after verification but before delivery" : "before the first inventory Effect";
  test(`revoking a directory grant ${when} retires the caller and preserves the ledger`, async t => {
    const app = createStockTasks({ grants: () => ["stock.read", "stock.write"] });
    const before = app.snapshot();
    const delivery = Promise.withResolvers();
    let active;
    const { member, agent, reference } = await connect(t, "stock", {
      ...app.agent,
      async invoke(...args) {
        active = app.agent.invoke(...args);
        const outcome = await active;
        await delivery.promise;
        return outcome;
      },
    }, "ledger");
    const grant = member.grant(reference, "reserve_stock");
    const pending = agent.invoke(reference, "reserve_stock", { item: "retired" }, grant.permit);
    assert.ok(active);
    if (committed) assert.equal((await active).status, "verified");
    assert.equal(grant.revoke(), true);
    delivery.resolve();
    assert.deepEqual(await pending, { status: "cancelled", possiblePartialEffects: true, error: "permission_revoked" });
    const drained = await active;
    assert.deepEqual(app.snapshot(), committed
      ? { available: 9007199254740998n, reservations: [[9007199254740993n, "retired"]] } : before);
    assert.equal(drained.status, committed ? "verified" : "cancelled");
  });
}

for (const [reason, change] of [
  ["wrong profile", data => { data.profile = "lese.interface"; }],
  ["unknown schema", data => { data.schema_version = 2; }],
  ["non-string input", data => { data.tasks[1].parameters.item = "integer"; }],
  ["missing inputs", data => { delete data.tasks[1].parameters; }],
  ["missing effect", data => { delete data.tasks[1].effect; }],
]) {
  test(`directory refuses a scalar declaration with ${reason} before publication`, async () => {
    const data = fixture("host-semantics/stock-tasks-v1");
    change(data);
    let closed = 0;
    const host = { discover: () => data, close() { closed++; } };
    await assert.rejects(bindParticipant("stock", host, "ledger"), /invalid_manifest/);
    assert.equal(closed, 1);
  });
}
