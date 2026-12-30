import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { getOperationInterruption } from "@leselang/bridge/node";
import { readContributions } from "../agent/result-sources.mjs";

const { snapshot, rows, contributions } = JSON.parse(await readFile(new URL(
  "../../../fixtures/application-operations/batch-evidence.json", import.meta.url)));
const grants = () => ["reports.read"];
const signal = () => AbortSignal.timeout(10000);
const publish = data => Object.freeze({ id: snapshot.id, rows: Object.freeze(data.map(row => Object.freeze({ ...row }))) });

async function inspect(data, expected = snapshot) {
  const report = publish(data), before = structuredClone(report);
  const result = await readContributions(expected, () => report, signal(), grants);
  assert.deepEqual(report, before);
  return result;
}

test("a read-only snapshot attributes each job to the original request, independent of row order", async () => {
  const expected = { complete: true, contributions, pages: 1 };
  assert.deepEqual(await inspect(rows), expected);
  assert.deepEqual(await inspect(rows.toReversed()), expected);
});

test("twelve rows cannot hide a duplicate, a missing job, a wrong version or a swapped source", async () => {
  for (const [fault, reason] of [
    [data => { data[1] = data[0]; }, "duplicate_job"],
    [data => { data[2].jobId = "replacement"; }, "unexpected_job"],
    [data => { delete data[3].jobId; }, "missing_job"],
    [data => { delete data[1].sourceRunId; }, "source_mismatch"],
    [data => { data[11].inputVersion = "revision-8"; }, "input_mismatch"],
    [data => { data[1].sourceRunId = "B"; data[2].sourceRunId = "A"; }, "source_mismatch"],
  ]) {
    const data = structuredClone(rows);
    fault(data);
    assert.equal(data.length, snapshot.total);
    assert.deepEqual(await inspect(data), { complete: false, reason });
  }
  assert.deepEqual(await inspect(rows.slice(1)), { complete: false, reason: "missing_job" });
});

test("an incomplete, ambiguous or oversized source manifest cannot initiate any reads", async () => {
  for (const change of [
    pin => pin.receipts.shift(),
    pin => { pin.receipts[2].inputVersion = "revision-8"; },
    pin => { pin.receipts[1].jobIds[0] = "j01"; },
    pin => { pin.receipts[1].runId = "A"; },
    pin => { pin.receipts[1].jobIds[0] = ""; },
    pin => { pin.id = null; },
    pin => { pin.total = 65; pin.receipts[2].jobIds = Array.from({ length: 61 }, (_, i) => "other-" + i); },
  ]) {
    const pin = structuredClone(snapshot);
    change(pin);
    assert.deepEqual(await readContributions(pin, () => assert.fail("must reject before reading"), signal(), grants),
      { complete: false, reason: "invalid_manifest" });
  }
});

const wide = rows.map((row, index) => ({ ...row, note: "观".repeat(235) + index }));
test("bounded pages use the pinned receipts even when the caller changes the input object", async () => {
  const report = publish(wide), pin = structuredClone(snapshot);
  const pending = readContributions(pin, () => report, signal(), grants);
  pin.receipts[2].jobIds.length = 0;
  pin.inputVersion = "changed";
  const result = await pending;
  assert.deepEqual(result, { complete: true, contributions, pages: 3 });
  const mixed = structuredClone(wide);
  mixed[11] = mixed[0];
  assert.deepEqual(await inspect(mixed), { complete: false, reason: "duplicate_job" });
});

// The owner is consulted by the handler, verification, then page delivery.
// Attribution has its own delivery boundary after awaiting the last page.
const pageChecks = 3;

test("a replacement during attribution cannot splice two snapshots, even under the same ID", async () => {
  const original = publish(wide);
  for (const id of [snapshot.id, "report-4"]) {
    const replacement = { id, rows: original.rows };
    for (const changeAt of [pageChecks, pageChecks + 1]) {
      let calls = 0;
      const current = () => ++calls < changeAt ? original : replacement;
      await assert.rejects(readContributions(snapshot, current, signal(), grants),
        changeAt === pageChecks ? /snapshot_expired/
          : error => getOperationInterruption(error)?.code === "snapshot_changed");
      assert.equal(calls, changeAt);
    }
  }
});

test("the provenance reader stops without a grant and withholds counts on revocation or cancellation", async () => {
  let reads = 0;
  const report = publish(wide);
  const current = () => { reads++; return report; };
  await assert.rejects(readContributions(snapshot, current, signal()));
  assert.equal(reads, 0);
  await assert.rejects(readContributions(snapshot, current, signal(), () => reads < 2 ? grants() : []),
    /directory_read_withheld/);
  assert.equal(reads, 2);
  const stop = new AbortController();
  await assert.rejects(readContributions(snapshot, () => {
    if (++reads === 4) stop.abort();
    return report;
  }, stop.signal, grants), { name: "AbortError" });
  assert.equal(reads, 4);
});

for (const stage of ["snapshot", "grant"]) {
  test(`a throwing final ${stage} preserves the visit outcome for attribution`, async () => {
    const report = publish(rows);
    for (const leave of [false, true]) {
      const visit = new AbortController();
      const ownerError = new Error("directory_unavailable");
      const closed = new Error("view_closed");
      let reads = 0, finalGrants = 0;
      function unavailable() {
        if (leave) visit.abort(closed);
        throw ownerError;
      }
      function current() {
        if (++reads === pageChecks + 1 && stage === "snapshot") unavailable();
        return report;
      }
      function policy() {
        if (reads === pageChecks + 1) { finalGrants++; unavailable(); }
        return grants();
      }
      await assert.rejects(readContributions(snapshot, current, visit.signal, policy),
        error => error === (leave ? closed : ownerError));
      assert.equal(reads, pageChecks + 1);
      assert.equal(finalGrants, stage === "snapshot" ? 0 : 1);
      assert.deepEqual(report.rows, rows);
    }
  });
}

for (const change of ["revoke", "replace"]) {
  const event = change === "revoke" ? "grant revocation" : "snapshot replacement";
  test(event + " after final verification withholds the combined counts", async () => {
    let report = publish(rows), granted = true, reads = 0, retired = false;
    const current = () => {
      assert.ok(granted, "reading a retired directory");
      reads++;
      return report;
    };
    const policy = () => {
      if (reads === pageChecks && !retired) {
        // The last page has been checked. Retire it before its caller resumes.
        queueMicrotask(() => {
          retired = true;
          if (change === "revoke") granted = false;
          else report = publish(rows);
        });
      }
      return granted ? grants() : [];
    };
    await assert.rejects(readContributions(snapshot, current, signal(), policy),
      change === "revoke" ? /directory_read_withheld/ : /snapshot_expired/);
    assert.ok(retired);
  });
}

test("the last owner check cannot publish counts if it retires read authority", async () => {
  const report = publish(rows);
  let reads = 0;
  const current = () => { reads++; return report; };
  await assert.rejects(readContributions(snapshot, current, signal(), () => reads <= pageChecks ? grants() : []),
    /directory_read_withheld/);
  assert.equal(reads, pageChecks + 1);
});
