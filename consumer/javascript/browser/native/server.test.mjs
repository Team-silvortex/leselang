import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { openTicketProcess } from "../../agent/ticket-process.mts";
import { createHostDirectory } from "../../agent/directory/directory.mjs";

const { envelope } = JSON.parse(readFileSync(new URL("../../../../fixtures/handoff/v1.json", import.meta.url)));
const { id, target } = envelope;
test("the native draft build isolates the networked entry from the offline files", () => {
  const bundle = name => readFileSync(new URL("../../../../target/browser-wasm/" + name + ".html", import.meta.url), "utf8");
  for (const name of ["draft", "queue", "tab-workflow"]) {
    assert.ok(bundle(name).includes("connect-src 'none'"));
  }
  const html = bundle("native-draft");
  assert.ok(html.includes("connect-src 'self'"));
  assert.ok(html.includes("<!--native-pair-->"));
});

test("a directory invitation only accepts page replies and disconnect during admission publishes nothing", { timeout: 5000 }, async t => {
  const { startDirectoryEditor } = await import("./server.mjs");
  const directory = createHostDirectory();
  const initial = directory.agent.discover().checkpoint;
  const page = await startDirectoryEditor(directory);
  t.after(() => page.close());
  const { origin } = page.url;
  const html = await (await fetch(page.url)).text();
  const path = html.match(/data-channel="(\/[a-f0-9-]+)"/)[1];
  assert.equal((await fetch(page.url)).status, 410);
  const post = (op, body = "", from = origin) => fetch(origin + path + "/" + op, {
    method: "POST", headers: { origin: from, "content-type": "text/plain" }, body,
  });
  assert.equal((await post("open", "", "null")).status, 403);
  assert.equal((await post("reply", "{}")).status, 409);
  assert.equal((await post("open", "unexpected")).status, 409);
  const stream = await post("open");
  assert.equal(stream.status, 200);
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let line = "";
  while (!line.includes("\n")) {
    const { done, value } = await reader.read();
    assert.ok(!done, "the launcher closed before greeting the editor");
    line += value;
  }
  const first = JSON.parse(line);
  assert.equal(first.kind, "call");
  assert.equal(first.method, "describe");
  assert.equal((await post("open")).status, 409);
  assert.equal((await post("reply", JSON.stringify(first))).status, 400);
  for (const op of ["select", "grant", "invoke", "snapshot"]) assert.equal((await post(op)).status, 404);
  await reader.cancel();
  await page.retired;
  assert.equal(await page.joined, undefined);
  assert.equal((await post("open")).status, 410);
  assert.deepEqual(directory.agent.changes(initial).events, []);
});

test("one document can request one verified ticket, without access to private queue commands", async t => {
  const { startNativeDraft } = await import("./server.mjs");
  const queue = openTicketProcess({ allowQueue: true });
  t.after(() => queue.close());
  const app = await startNativeDraft(queue);
  t.after(() => app.close());
  const { origin } = app.url;
  assert.equal((await fetch(origin)).status, 404);
  const page = await fetch(app.url);
  assert.equal(page.status, 200);
  const path = (await page.text()).match(/data-channel="(\/[a-f0-9-]+)"/)[1];
  assert.equal((await fetch(app.url)).status, 410);
  const post = (op, body, from = origin) => fetch(origin + path + "/" + op, {
    method: "POST", headers: { origin: from, "content-type": "text/plain" }, body,
  });
  assert.equal((await post("pair", JSON.stringify(target), "null")).status, 403);
  assert.equal((await post("pair", "x".repeat(33000))).status, 413);
  for (const method of ["inspect", "advance", "revoke"]) assert.equal((await post(method, id)).status, 404);
  const send = async (op, body) => (await post(op, body)).json();
  const pair = await send("pair", JSON.stringify(target));
  assert.equal(pair.catalog.tasks[0].id, "call_ticket");
  const call = await send("call_ticket", id);
  assert.equal(call.effects, 2);
  assert.deepEqual(call.handoff.target, target);
  assert.equal(call.handoff.value, "A001");
  assert.deepEqual((await send("claim", id)).handoff, call.handoff);
  assert.equal((await send("claim", id)).ok, false);
  assert.equal((await send("call_ticket", "different-id")).ok, false);
  assert.deepEqual(await queue.request({op:"inspect"}), {ok:true, calls:1, ticket:"A001"});
});
