import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createHostDirectory } from "../agent/directory/directory.mjs";
import { startApplication } from "../agent/directory/process.mjs";

const fixture = JSON.parse(readFileSync(new URL("../../../fixtures/discovery/v1.json", import.meta.url)));

test("the mapped Rust VM reports its two Effects only to the owning call at the selected level", async t => {
  const phases = ["effect_requested", "effect_authorized", "effect_dispatched", "effect_accepted"];
  for (const minLevel of [undefined, "debug", "info", "warn"]) {
    const rows = [];
    const directory = createHostDirectory({ log: minLevel && { minLevel, sink: row => rows.push(row) } });
    const source = await startApplication(directory, "catalog", { executor: "rust" });
    t.after(() => source.close());
    const { agent } = directory;
    const ref = agent.resolve({ instance: source.instance });
    const grant = source.grant(ref, "inspect");
    for (let i = 1; i <= 2; i++) {
      rows.length = 0;
      const result = await agent.invoke(ref, "inspect", {}, grant.permit);
      assert.deepEqual(result, { status: "verified", possiblePartialEffects: false, effects: 2,
        result: { type: "string", value: fixture.values.selection } });
      assert.equal((await source.snapshot()).reads, i);
      const records = rows.filter(row => row.runtime);
      const expected = minLevel === "debug" ? ["session_started", ...phases, ...phases, "session_completed"]
        : minLevel === "info" ? ["session_started", "session_completed"] : [];
      assert.deepEqual(records.map(row => row.runtime.event), expected);
      const call = rows.find(row => row.event === "call_dispatched");
      for (const { runtime, call_id, grant_id, context_id } of records) {
        assert.equal(runtime.session_id, call.call_id);
        assert.equal(call_id, call.call_id);
        assert.equal(grant_id, call.grant_id);
        assert.equal(context_id, call.context_id);
        assert.equal(runtime.kind, "lese_log");
        if (runtime.effect_index) assert.equal(runtime.operation, runtime.effect_index === 1 ? "catalog.current" : "catalog.title");
      }
      assert.doesNotMatch(JSON.stringify(rows), /document-7|arguments|result|permit|challenge/);
    }
    await source.close();
  }
});

test("a Rust catalog joins the directory and inspects its selection only on an authorized call", async t => {
  const directory = createHostDirectory();
  const source = await startApplication(directory, "catalog", { executor: "rust" });
  t.after(() => source.close());
  assert.equal(source.executor, "rust");
  assert.notEqual(source.pid, process.pid);
  const { agent } = directory;
  const [{ reference, tasks }] = agent.discover().entries;
  assert.deepEqual({ object: reference.object, tasks }, fixture.participants[0].objects[0]);
  const state = { selected: fixture.selection_history[0], title: fixture.values.selection, revision: "0", reads: 0 };
  assert.deepEqual(await source.snapshot(), state);
  assert.equal((await agent.invoke(reference, "inspect", {}, {})).error, "permission_denied");
  assert.deepEqual(await source.snapshot(), state);
  const { permit } = source.grant(reference, "inspect");
  assert.deepEqual(await agent.invoke(reference, "inspect", {}, permit), {
    status: "verified", possiblePartialEffects: false, effects: 2,
    result: { type: "string", value: state.title },
  });
  assert.deepEqual(await source.snapshot(), { ...state, reads: 1 });
  await source.close();
  assert.equal((await agent.invoke(reference, "inspect", {}, permit)).error, "stale_reference");
  assert.deepEqual(agent.discover().entries, []);
});

test("A to B to A expires both revisions even with identical titles and preserves an unrelated grant", async t => {
  const directory = createHostDirectory();
  const { agent } = directory;
  const open = async () => {
    const source = await startApplication(directory, "catalog", { executor: "rust" });
    t.after(() => source.close());
    return source;
  };
  const first = await open(), other = await open();
  const lookup = source => agent.resolve({ instance: source.instance, task: "inspect" });
  const stable = lookup(other), unaffected = other.grant(stable, "inspect");
  const checkpoint = agent.discover().checkpoint;
  const original = lookup(first);
  let previous = original;
  for (const selected of fixture.selection_history.slice(1)) {
    const grant = first.grant(previous, "inspect");
    const changed = first.select(selected);
    assert.equal(grant.signal.aborted, true);
    await changed;
    const current = lookup(first);
    const revision = String(Number(previous.revision) + 1);
    assert.deepEqual(current, { ...original, revision });
    assert.deepEqual(await first.snapshot(), { selected, title: fixture.values.selection, revision, reads: 0 });
    assert.equal((await agent.invoke(previous, "inspect", {}, grant.permit)).error, "stale_reference");
    assert.equal((await agent.invoke(current, "inspect", {}, grant.permit)).error, "permission_denied");
    previous = current;
  }
  assert.deepEqual(agent.changes(checkpoint).events.map(event => event.kind), ["changed", "changed"]);
  assert.equal((await agent.invoke(stable, "inspect", {}, unaffected.permit)).status, "verified");
  const fresh = first.grant(previous, "inspect");
  assert.equal((await agent.invoke(previous, "inspect", {}, fresh.permit)).status, "verified");
  assert.equal((await first.snapshot()).reads, 1);
});

test("changing the selection while the native read is in flight discards its original reply", async t => {
  const directory = createHostDirectory();
  const { agent } = directory;
  const source = await startApplication(directory, "catalog", { executor: "rust" });
  t.after(() => source.close());
  const original = agent.resolve({ host: "catalog" });
  const grant = source.grant(original, "inspect");
  await assert.rejects(source.select("unknown"), /invalid_selection/);
  assert.equal(grant.signal.aborted, false);
  const pending = agent.invoke(original, "inspect", {}, grant.permit);
  const changing = source.select("B");
  await assert.rejects(source.select("A"), /invalid_selection/);
  assert.deepEqual(await pending, { status: "cancelled", error: "stale_reference", possiblePartialEffects: true });
  const next = await changing;
  assert.deepEqual(await source.snapshot(), { selected: "B", title: fixture.values.selection, reads: 1, revision: "1" });
  assert.equal((await agent.invoke(next, "inspect", {}, source.grant(next, "inspect").permit)).status, "verified");
  assert.equal((await source.snapshot()).reads, 2);
});
