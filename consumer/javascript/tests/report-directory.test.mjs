import assert from "node:assert/strict";
import test from "node:test";
import { getOperationInterruption } from "@leselang/bridge/node";
import * as reports from "../agent/report-pages.mjs";

const grants = () => ["reports.read"];
const id = "review-07";
const rows = ["春", "空"].map(path => ({ path: path.repeat(700), indices: [0] }));

async function read(current, offset, policy = grants) {
  const text = await reports.readDirectoryPage(current, id, offset, new AbortController().signal, { grants: policy });
  assert.ok(Buffer.byteLength(text) <= 4096);
  return JSON.parse(text);
}

test("a directory response keeps complete Unicode rows and returns the first unread offset", async () => {
  const snapshot = { id, rows };
  assert.ok(Buffer.byteLength(JSON.stringify({ id, offset: 0, rows, nextOffset: null })) > 4096);
  const first = await read(() => snapshot, 0);
  assert.deepEqual(first, { id, offset: 0, rows: [rows[0]], nextOffset: 1 });
  const last = await read(() => snapshot, first.nextOffset);
  assert.deepEqual(last, { id, offset: 1, rows: [rows[1]], nextOffset: null });
});

test("a full page includes separators and the actual continuation offset", async () => {
  const small = { path: "a", indices: [7] };
  const large = { path: "春", indices: [9] };
  const page = { id, offset: 8, rows: [small, large], nextOffset: 10 };
  large.path += "x".repeat(4096 - Buffer.byteLength(JSON.stringify(page)));
  const snapshot = { id, rows: [...Array(8).fill(small), small, large, small] };
  assert.deepEqual(await read(() => snapshot, 8), page);
  assert.deepEqual(await read(() => snapshot, 10), { id, offset: 10, rows: [small], nextOffset: null });
});

test("an invalid or oversized snapshot ID never starts a directory read", async () => {
  for (const badId of ["", "文".repeat(1400), "a".repeat(4096)]) {
    assert.throws(() => reports.prepareDirectoryRead(() => assert.fail(), badId, 0), /invalid_directory_id/);
  }
});

function interrupted(code) {
  return error => {
    assert.deepEqual(getOperationInterruption(error), { operation: "reports.directory", requestId: 1, code });
    assert.doesNotMatch(error.message, /文|春|private|review-07/);
    return true;
  };
}

test("the complete encoded page fits at 4096 bytes and refuses one extra byte", async () => {
  const row = { path: '春"\\\n🙂', indices: [0] };
  const encoded = () => JSON.stringify({ id, offset: 0, rows: [row], nextOffset: null });
  row.path += "x".repeat(4096 - Buffer.byteLength(encoded()));
  const snapshot = { id, rows: [row] };
  assert.equal(Buffer.byteLength(encoded()), 4096);
  assert.deepEqual(await read(() => snapshot, 0), JSON.parse(encoded()));
  const larger = { id, rows: [{ ...row, path: row.path + "x" }] };
  await assert.rejects(read(() => larger, 0), interrupted("row_too_large"));
});

test("an oversized path or index list cannot be truncated, skipped or turned into an empty page", async () => {
  for (const row of [
    { path: "文".repeat(1400), indices: [0] },
    { path: "文".repeat(1070), indices: Array.from({ length: 256 }, (_, i) => i) },
  ]) {
    const snapshot = { id, rows: [rows[0], row, rows[1]] };
    const first = await read(() => snapshot, 0);
    assert.deepEqual(first, { id, offset: 0, rows: [rows[0]], nextOffset: 1 });
    await assert.rejects(read(() => snapshot, first.nextOffset), interrupted("row_too_large"));
  }
});

test("an empty directory has a terminal page only at offset zero", async () => {
  const empty = { id, rows: [] };
  assert.deepEqual(await read(() => empty, 0), { ...empty, offset: 0, nextOffset: null });
  const full = { id, rows };
  for (const [snapshot, offset] of [[empty, 1], [full, rows.length], [full, Number.MAX_SAFE_INTEGER]]) {
    await assert.rejects(read(() => snapshot, offset), interrupted("invalid_offset"));
  }
  for (const offset of [-1, 1.5, 2 ** 53, "0"]) {
    assert.throws(() => reports.prepareDirectoryRead(() => full, id, offset), /invalid_directory_offset/);
  }
});

test("a new snapshot or revoked grant stops a later page without reading a replacement", async () => {
  const first = { id, rows };
  const page = await read(() => first, 0);
  let replacementReads = 0;
  const replacement = { id: "review-08", get rows() { replacementReads++; return rows; } };
  await assert.rejects(read(() => replacement, page.nextOffset), interrupted("snapshot_changed"));
  let current = first;
  await assert.rejects(read(() => { const original = current; current = replacement; return original; }, 0),
    /unverified_directory/);
  let observations = 0;
  await assert.rejects(read(() => { observations++; return first; }, page.nextOffset, () => []));
  assert.equal(observations, 0);
  assert.equal(replacementReads, 0);
});

test("the owner can withdraw read authority during final verification", async () => {
  const snapshot = { id, rows };
  let reads = 0;
  const current = () => { reads++; return snapshot; };
  await assert.rejects(read(current, 0, () => reads < 2 ? grants() : []), /directory_read_withheld/);
  assert.equal(reads, 2);
});

for (const nextId of ["review-08", id]) {
  test(`a directory replaced after verification withholds the old page (next ID ${nextId})`, async () => {
    const original = Object.freeze({ id, rows });
    let active = original, checks = 0, replacementReads = 0;
    const next = { id: nextId, get rows() { replacementReads++; return rows; } };
    function current() {
      // The verifier still sees the original. Publication changes before the reader resumes.
      if (++checks === 2) queueMicrotask(() => { active = next; });
      return active;
    }
    const delivered = [];
    await assert.rejects(read(current, 0).then(page => delivered.push(page)), /snapshot_expired/);
    assert.equal(active, next);
    assert.equal(replacementReads, 0);
    assert.deepEqual(delivered, []);
  });
}

test("a directory owner can retire the grant after verification, before delivery", async () => {
  const snapshot = { id, rows };
  let checks = 0, granted = true;
  function current() {
    if (++checks === 3) granted = false;
    return snapshot;
  }
  await assert.rejects(read(current, 0, () => granted ? grants() : []), /directory_read_withheld/);
  assert.equal(checks, 3);
});

test("cancelling during a directory read preserves the caller's cancellation reason", async () => {
  const stop = new AbortController();
  let reads = 0;
  const current = () => {
    reads++;
    stop.abort(new Error("view_closed"));
    return { id, rows };
  };
  await assert.rejects(reports.readDirectoryPage(current, id, 0, stop.signal, { grants }),
    error => error === stop.signal.reason);
  assert.equal(reads, 1);
});

test("cancelling during directory verification preserves the caller's cancellation reason", async () => {
  const snapshot = { id, rows }, stop = new AbortController();
  let reads = 0;
  const current = () => {
    if (++reads === 2) stop.abort(new Error("view_closed"));
    return snapshot;
  };
  await assert.rejects(reports.readDirectoryPage(current, id, 0, stop.signal, { grants }),
    error => error === stop.signal.reason);
  assert.equal(reads, 2);
});
