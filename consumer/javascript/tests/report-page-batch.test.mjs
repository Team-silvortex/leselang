import assert from "node:assert/strict";
import test from "node:test";
import { createReportStore, openReportReader } from "../agent/report-pages.mjs";

test("concurrent batched reads keep their own snapshot, page sequence and verified body", async t => {
  const bodies = ["a".repeat(4096) + "b".repeat(4096) + "c", "1".repeat(4096) + "2".repeat(4096) + "3"];
  const snapshots = bodies.map(text => {
    const store = createReportStore();
    store.publish(text);
    return store;
  });
  const firstManifest = Promise.withResolvers();
  const calls = new Map(snapshots.map(store => [store.summary().id, []]));
  let summaries = 0;
  const reader = openReportReader({
    summary() {
      const snapshot = snapshots[summaries++];
      firstManifest.resolve();
      return snapshot.summary();
    },
    page(id, index) {
      calls.get(id).push(index);
      return snapshots.find(store => store.summary().id === id).page(id, index);
    },
  }, { grants: () => ["reports.read"] });
  t.after(() => reader.close());

  const first = reader.readProfiled(new AbortController().signal);
  await Promise.race([firstManifest.promise, first]);
  const second = reader.readProfiled(new AbortController().signal);
  const results = await Promise.all([first, second]);
  assert.equal(summaries, 2);
  assert.deepEqual(results.map(result => result.body), bodies);
  for (const indexes of calls.values()) assert.deepEqual(indexes, [0, 1, 2]);
  for (const { sessions } of results) {
    assert.deepEqual(sessions.map(({ execution }) => execution.worker_profile.effects_accepted), [1, 3]);
  }
});

test("each page rechecks the live grant even after the first page was returned", async t => {
  const store = createReportStore();
  const body = "x".repeat(8193);
  store.publish(body);
  const id = store.summary().id;
  const calls = [];
  let checks = 0, secondPageCheck, revokeAt = Infinity;
  const reader = openReportReader({
    summary: store.summary,
    page(requestedId, index) {
      assert.equal(requestedId, id);
      calls.push(index);
      if (index === 1) secondPageCheck = checks;
      return store.page(requestedId, index);
    },
  }, { grants() { return ++checks >= revokeAt ? [] : ["reports.read"]; } });
  t.after(() => reader.close());
  const signal = new AbortController().signal;
  assert.equal(await reader.read(signal), body);
  assert.deepEqual(calls, [0, 1, 2]);

  // Repeat the trace and withdraw the grant at the check immediately before page 1's owner callback.
  revokeAt = secondPageCheck;
  checks = 0;
  calls.length = 0;
  await assert.rejects(reader.read(signal));
  assert.deepEqual(calls, [0]);
  assert.ok(checks >= revokeAt);
});

test("a stopped batch withholds the body and never restarts from the summary", async t => {
  const original = "A".repeat(8193), replacement = "B".repeat(8193);
  const cases = [
    { event: "revoke", indexes: [0] },
    { event: "cancel", indexes: [0], error: /cancel|abort/i },
    { event: "replace", indexes: [0, 1], error: /snapshot_expired/ },
    { event: "replace-after-first-batch", indexes: [0, 1, 2], error: /snapshot_expired/, pagesPerSession: 2 },
    { event: "missing", indexes: [0, 1], error: /snapshot_expired/ },
    { event: "wrong-bytes", indexes: [0, 1, 2], error: /report_digest_mismatch/ },
  ];
  for (const { event, indexes, error, pagesPerSession } of cases) {
    await t.test(event, async t => {
      const store = createReportStore();
      store.publish(original);
      const oldId = store.summary().id;
      const controller = new AbortController();
      let summaries = 0, readGranted = true;
      const calls = [];
      const reader = openReportReader({
        summary() { summaries++; return store.summary(); },
        page(id, index) {
          calls.push([id, index]);
          const value = store.page(id, index);
          if (index === 0) {
            if (event === "revoke") readGranted = false;
            if (event === "cancel") controller.abort();
            if (event === "replace") store.publish(replacement);
          }
          if (event === "replace-after-first-batch" && index === 1) store.publish(replacement);
          if (event === "missing" && index === 1) return null;
          if (event === "wrong-bytes" && index === 1) return "z".repeat(4096);
          return value;
        },
      }, { grants: () => readGranted ? ["reports.read"] : [], pagesPerSession });
      t.after(() => reader.close());

      const delivered = [];
      await assert.rejects(reader.read(controller.signal).then(body => delivered.push(body)), error);
      assert.deepEqual(calls, indexes.map(index => [oldId, index]));
      assert.deepEqual(delivered, []);
      assert.equal(summaries, 1);
      assert.equal(store.summary().id === oldId, !event.startsWith("replace"));
    });
  }
});
