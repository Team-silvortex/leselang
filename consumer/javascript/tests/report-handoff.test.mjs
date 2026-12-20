import assert from "node:assert/strict";
import test from "node:test";
import { createRegisteredApplication } from "@leselang/bridge";
import { runGuardedProgram } from "../agent/guarded-submit-worker.mjs";
import { createReportStore, openReportReader } from "../agent/report-pages.mjs";

// The GUI exposes a reference. Only the separate scalar host can read the body.
async function observeSnapshot(store) {
  const app = createRegisteredApplication({
    report: { read: () => ({ role: "text_field", title: "Report snapshot", value: store.summary().id,
      enabled: true, editable: false, clicks: 0 }) },
  });
  const source = `fn main() = bind(item: gui.find(name: "report"), body:
    bind(state: gui.observe(target: item), body: field(value: state, name: "value")))`;
  const report = await runGuardedProgram(app, source);
  assert.equal(report.effects, 2);
  assert.deepEqual(report.objects_before, report.objects_after);
  assert.deepEqual(report.objects_after, app.observe());
  assert.deepEqual(report.result, { type: "string", value: store.summary().id });
  return report.result.value;
}

for (const [label, body, pages] of [
  ["ASCII", JSON.stringify("x".repeat(65_534)), 16],
  ["Chinese", JSON.stringify("中".repeat(21_844) + "aa"), 17],
]) {
  test(`a GUI snapshot pins the same 64 KiB ${label} report across batch sizes`, async t => {
    const store = createReportStore();
    assert.equal(Buffer.byteLength(body), 65_536);
    store.publish(body);
    const snapshotId = await observeSnapshot(store);
    for (const pagesPerSession of [1, 8]) {
      const reader = openReportReader(store, { grants: () => ["reports.read"], pagesPerSession });
      t.after(() => reader.close());
      const selection = { snapshotId };
      const pending = reader.readProfiled(new AbortController().signal, selection);
      selection.snapshotId = "changed after admission";
      const result = await pending;
      assert.equal(result.body, body);
      assert.equal(result.sessions.length, 1 + Math.ceil(pages / pagesPerSession));
      assert.equal(result.sessions.reduce((n, s) => n + s.execution.worker_profile.effects_accepted, 0), 1 + pages);
    }
  });
}

test("a GUI snapshot replaced before the manifest cannot redirect a read", async t => {
  const store = createReportStore();
  store.publish("original");
  const snapshotId = await observeSnapshot(store);
  store.publish("original"); // Same content, different publication.
  assert.notEqual(store.summary().id, snapshotId);
  for (const method of ["read", "readProfiled"]) {
    const pages = [];
    const reader = openReportReader({
      summary: store.summary,
      page(id, index) { pages.push([id, index]); return store.page(id, index); },
    }, { grants: () => ["reports.read"] });
    t.after(() => reader.close());
    await assert.rejects(reader[method](new AbortController().signal, { snapshotId }), /snapshot_expired/);
    assert.deepEqual(pages, []);
  }
});

test("leaving the report cancels a pinned batch without delivering or restarting it", async t => {
  const store = createReportStore();
  store.publish("x".repeat(8193));
  const snapshotId = await observeSnapshot(store);
  const visit = new AbortController();
  const calls = [], delivered = [];
  const reader = openReportReader({
    summary() { calls.push("manifest"); return store.summary(); },
    page(id, index) {
      calls.push([id, index]);
      const page = store.page(id, index);
      visit.abort();
      return page;
    },
  }, { grants: () => ["reports.read"] });
  t.after(() => reader.close());
  await assert.rejects(reader.read(visit.signal, { snapshotId }).then(body => delivered.push(body)), /cancel|abort/i);
  assert.deepEqual(calls, ["manifest", [snapshotId, 0]]);
  assert.deepEqual(delivered, []);
  assert.equal(store.summary().id, snapshotId);
});

for (const phase of ["empty manifest", "last page"]) {
  test(`a GUI snapshot retired at the ${phase} is withheld before delivery`, async t => {
    const store = createReportStore();
    store.publish(phase === "empty manifest" ? "" : "x".repeat(4097));
    const snapshotId = await observeSnapshot(store);
    const calls = [], delivered = [];
    const reader = openReportReader({
      summary() {
        const summary = store.summary();
        if (phase === "empty manifest" && summary.id === snapshotId) store.publish("replacement");
        return summary;
      },
      page(id, index) {
        calls.push([id, index]);
        const page = store.page(id, index);
        if (index === 1) store.publish("replacement");
        return page;
      },
    }, { grants: () => ["reports.read"] });
    t.after(() => reader.close());
    await assert.rejects(reader.read(new AbortController().signal, { snapshotId })
      .then(body => delivered.push(body)), /snapshot_expired/);
    assert.deepEqual(calls, phase === "empty manifest" ? [] : [[snapshotId, 0], [snapshotId, 1]]);
    assert.deepEqual(delivered, []);
  });
}
