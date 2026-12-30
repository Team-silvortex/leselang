import assert from "node:assert/strict";
import test from "node:test";
import { assembleReport, createReportStore, openReportReader, prepareReportBatch, prepareReportRead } from "../agent/report-pages.mjs";

function sample(bytes, character) {
  const width = Buffer.byteLength(character);
  return '"' + character.repeat(Math.floor((bytes - 2) / width)) + "a".repeat((bytes - 2) % width) + '"';
}

test("a published snapshot splits complete UTF-8 characters into bounded numbered pages", async () => {
  const store = createReportStore();
  for (const [bytes, character, count] of [[4096, "中", 1], [4097, "中", 2], [65536, "x", 16], [65536, "中", 17],
    [4099, "🙂", 2]]) {
    const body = sample(bytes, character);
    store.publish(body);
    const summary = store.summary();
    assert.equal(summary.bytes, bytes);
    assert.equal(summary.pages, count);
    const indexes = [];
    const result = await assembleReport(summary, (id, index) => {
      indexes.push(index);
      const part = store.page(id, index);
      assert.ok(part.isWellFormed() && Buffer.byteLength(part) <= 4096);
      return part;
    }, new AbortController().signal);
    assert.deepEqual(indexes, Array.from({ length: count }, (_, i) => i));
    assert.equal(result, body);
  }
});

test("the real worker reads the published snapshot under a read-only grant", async t => {
  const store = createReportStore(), body = sample(4097, "中");
  store.publish(body);
  const { id } = store.summary(), calls = [];
  let grants = [];
  const reader = openReportReader({
    summary() { calls.push("summary"); return store.summary(); },
    page(snapshot, index) { calls.push([snapshot, index]); return store.page(snapshot, index); },
  }, { grants: () => grants });
  t.after(() => reader.close());
  await assert.rejects(reader.read(new AbortController().signal));
  assert.deepEqual(calls, []);
  grants = ["reports.read"];
  assert.equal(await reader.read(new AbortController().signal), body);
  assert.deepEqual(calls, ["summary", [id, 0], [id, 1]]);
});

test("profiled report reads return the same bytes and one verified scalar sample per session", async t => {
  const store = createReportStore(), body = sample(4097, "中");
  store.publish(body);
  const reader = openReportReader(store, { grants: () => ["reports.read"] });
  t.after(() => reader.close());
  const signal = new AbortController().signal;
  assert.equal(await reader.read(signal), body);
  const measured = await reader.readProfiled(signal);
  assert.equal(measured.body, body);
  assert.deepEqual(measured.sessions.map(s => s.execution.request_count), [1, 2]);
  for (const { execution, verify_ns } of measured.sessions) {
    assert.equal(execution.worker_profile.exchange_count, execution.request_count);
    assert.equal(execution.worker_profile.effects_accepted, execution.request_count);
    assert.ok(Number.isSafeInteger(verify_ns) && verify_ns >= 0);
  }
  assert.equal(await reader.read(signal), body);
});

test("a rejected publication preserves the previous snapshot and its read limits", () => {
  const store = createReportStore();
  store.publish("complete");
  const prior = store.summary();
  for (const invalid of ["x".repeat(64 * 4096 + 1), "中".repeat(Math.floor(64 * 4096 / 3)), "\uD800"]) {
    assert.throws(() => store.publish(invalid));
    assert.equal(store.summary(), prior);
    assert.equal(store.page(prior.id, 0), "complete");
  }
  for (const invalid of [-1, 1, 0.5]) assert.throws(() => store.page(prior.id, invalid), /page_missing/);
});

test("partial, expired and mixed snapshots cannot be published as a complete result", async () => {
  for (const failure of ["missing", "replaced", "same-size-substitution", "cancel-late", "cancel-before"]) {
    const store = createReportStore();
    store.publish("a".repeat(4096) + "b");
    const summary = store.summary(), controller = new AbortController();
    const indexes = [], published = [];
    if (failure === "cancel-before") controller.abort();
    const reading = assembleReport(summary, (id, index) => {
      assert.equal(id, summary.id);
      indexes.push(index);
      if (index === 0) return store.page(id, index);
      if (failure === "missing") return undefined;
      if (failure === "replaced") store.publish("A".repeat(4096) + "B");
      if (failure === "same-size-substitution") return "z";
      if (failure === "cancel-late") controller.abort();
      return store.page(id, index);
    }, controller.signal).then(value => published.push(value));
    await assert.rejects(reading, { missing: /page_missing/, replaced: /snapshot_expired/,
      "same-size-substitution": /digest/, "cancel-late": /abort/i, "cancel-before": /abort/i }[failure]);
    assert.deepEqual(indexes, failure === "cancel-before" ? [] : [0, 1]);
    assert.deepEqual(published, []);
  }
});

test("a rejected page preserves the visit outcome and stops partial assembly", async () => {
  const store = createReportStore();
  store.publish("x".repeat(8193));
  const summary = store.summary();
  for (const leave of [false, true]) {
    const visit = new AbortController();
    const closed = new Error("view_closed"), unavailable = new Error("page_unavailable");
    const requests = [], delivered = [];
    const reading = assembleReport(summary, async (id, index) => {
      requests.push([id, index]);
      if (index === 0) return store.page(id, index);
      if (leave) visit.abort(closed);
      throw unavailable;
    }, visit.signal).then(text => delivered.push(text));
    await assert.rejects(reading, error => error === (leave ? closed : unavailable));
    assert.deepEqual(requests, [[summary.id, 0], [summary.id, 1]]);
    assert.deepEqual(delivered, []);
    assert.equal(store.summary(), summary);
  }
});

test("the reader rejects an unbounded manifest before requesting a page", async () => {
  const store = createReportStore();
  store.publish("x");
  for (const invalid of [{ pages: 65 }, { bytes: 64 * 4096 + 1 }, { sha256: "" }, { id: "" }]) {
    let calls = 0;
    await assert.rejects(assembleReport({ ...store.summary(), ...invalid }, () => { calls++; return "x"; },
      new AbortController().signal), /invalid_report_summary/);
    assert.equal(calls, 0);
  }
});

test("a mutable input manifest cannot redirect a later read to another snapshot", async () => {
  const store = createReportStore();
  store.publish("abc".repeat(2048));
  const input = { ...store.summary() };
  const issued = input.id, requested = [];
  const readPage = (id, index) => {
    requested.push(id);
    const page = store.page(id, index);
    if (index === 0) {
      store.publish("xyz".repeat(2048));
      Object.assign(input, store.summary());
    }
    return page;
  };
  await assert.rejects(assembleReport(input, readPage, new AbortController().signal), /snapshot_expired/);
  assert.deepEqual(requested, [issued, issued]);
});

test("cancellation inside the final grant callback withholds even a complete empty report", async t => {
  const store = createReportStore();
  store.publish("");
  const controller = new AbortController();
  let checks = 0, cancelAt;
  const reader = openReportReader(store, { grants() {
    if (++checks === cancelAt) controller.abort();
    return ["reports.read"];
  } });
  t.after(() => reader.close());
  assert.equal(await reader.read(controller.signal), "");
  // Repeat the same empty report and cancel within its last authorization check.
  cancelAt = checks;
  checks = 0;
  await assert.rejects(reader.read(controller.signal), { name: "AbortError" });
  assert.equal(checks, cancelAt);
});

test("a report must match the owner's read in this run, including its requested snapshot and page", async () => {
  const store = createReportStore();
  store.publish("abc");
  const summary = store.summary();
  const authority = { signal: new AbortController().signal, allows: () => true };
  for (const [name, args, type, expected, substitute] of [
    ["reports.summary", {}, "string", JSON.stringify(summary), JSON.stringify({ ...summary, id: "other" })],
    ["reports.page", { id: summary.id, index: "0" }, "optional_string", "abc", "xyz"],
  ]) {
    const read = prepareReportRead(store, args);
    const result = value => ({ report: { effects: 1, result: { type, value } } });
    assert.equal(read.verify(result(expected)), false);
    if (name === "reports.page") {
      await assert.rejects(read.registry.dispatch(name, { ...args, index: "1" }, authority), /unexpected_report_page/);
      await assert.rejects(read.registry.dispatch(name, { ...args, id: "other" }, authority), /unexpected_report_page/);
    }
    assert.equal(await read.registry.dispatch(name, args, authority), expected);
    assert.equal(read.verify(result(substitute)), false);
    assert.equal(read.verify(result(expected)), true);
    assert.equal(prepareReportRead(store, args).verify(result(expected)), false);
  }
});

test("page session budgets are whole numbers from one to eight", () => {
  for (const pagesPerSession of [0, -1, 1.5, 9, NaN, "2", null]) {
    assert.throws(() => openReportReader(createReportStore(), { pagesPerSession }), /invalid_pages_per_session/);
  }
});

test("one-page sessions preserve the original execution counts", async t => {
  const store = createReportStore();
  store.publish("x".repeat(4097));
  const reader = openReportReader(store, { grants: () => ["reports.read"], pagesPerSession: 1 });
  t.after(() => reader.close());
  const { body, sessions } = await reader.readProfiled(new AbortController().signal);
  assert.equal(body.length, 4097);
  assert.deepEqual(sessions.map(s => s.execution.worker_profile.effects_accepted), [1, 1, 1]);
});

test("each prior page must be echoed in order before the next owner read", async () => {
  const log = [], accepted = [];
  const read = prepareReportBatch({ page(id, index) { log.push([id, index]); return "page" + index; } },
    "issued", 5, 3, page => accepted.push(page));
  const authority = { signal: new AbortController().signal, allows: () => true };
  const page = (id, index) => read.registry.dispatch("reports.page", { id, index }, authority);
  const next = (index, previous) => read.registry.dispatch("reports.next", { index, previous }, authority);
  const result = (value, effects = 3, type = "optional_string") => ({ report: { effects, result: { type, value } } });
  await assert.rejects(next("5", null), /unexpected_report_page/);
  await assert.rejects(page("other", "5"), /unexpected_report_page/);
  await assert.rejects(page("issued", "6"), /unexpected_report_page/);
  assert.equal(await page("issued", "5"), "page5");
  await assert.rejects(page("issued", "5"), /unexpected_report_page/);
  await assert.rejects(next("6", "wrong"), /unexpected_report_page/);
  await assert.rejects(next("7", "page5"), /unexpected_report_page/);
  assert.equal(read.verify(result("page5")), false);
  assert.equal(await next("6", "page5"), "page6");
  assert.equal(await next("7", "page6"), "page7");
  await assert.rejects(next("8", "page7"), /unexpected_report_page/);
  assert.deepEqual(log, [["issued", 5], ["issued", 6], ["issued", 7]]);
  assert.deepEqual(accepted, ["page5", "page6"]);
  assert.equal(read.verify(result("page7", 2)), false);
  assert.equal(read.verify(result("page7", 3, "string")), false);
  assert.equal(read.verify(result("other")), false);
  assert.equal(read.verify(result("page7")), true);
});

test("64 full pages of JSON-escaped content fit the worker in eight page sessions", async t => {
  const body = Array.from({ length: 64 }, (_, i) => String.fromCharCode(i % 32).repeat(4096)).join("");
  const store = createReportStore();
  store.publish(body);
  const reader = openReportReader(store, { grants: () => ["reports.read"] });
  t.after(() => reader.close());
  const measured = await reader.readProfiled(new AbortController().signal);
  assert.equal(measured.body, body);
  assert.deepEqual(measured.sessions.map(s => s.execution.request_count), [1, ...Array(8).fill(8)]);
});

test("an invalid intermediate page stops owner reads within the batch", async t => {
  const store = createReportStore();
  store.publish("x".repeat(8193));
  for (const [value, error] of [["", /page_missing/], ["ab", /invalid_report_page/]]) {
    const indexes = [];
    const reader = openReportReader({
      summary: () => ({ ...store.summary(), bytes: 3 }),
      page(id, index) { indexes.push(index); return index === 0 ? "xx" : value; },
    }, { grants: () => ["reports.read"] });
    t.after(() => reader.close());
    await assert.rejects(reader.read(new AbortController().signal), error);
    assert.deepEqual(indexes, [0, 1]);
  }
});
