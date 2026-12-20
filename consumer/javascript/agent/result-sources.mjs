import { readDirectoryPage, requireDirectoryRead } from "./report-pages.mjs";

// The application supplies receipts captured independently of the final rows.
// Sixty-four jobs is a bound for this example, independent of the VM limits.
const validId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value);

function manifest(pin) {
  if (!validId(pin?.id) || !validId(pin.inputVersion) || !Number.isInteger(pin.total) || pin.total < 1 || pin.total > 64 ||
      !Array.isArray(pin.receipts) || pin.receipts.length > pin.total) return null;
  const owner = new Map(), counts = new Map();
  for (const receipt of pin.receipts) {
    if (!validId(receipt?.runId) || counts.has(receipt.runId) || receipt.inputVersion !== pin.inputVersion ||
        !Array.isArray(receipt.jobIds) || !receipt.jobIds.length || receipt.jobIds.length > pin.total - owner.size)
      return null;
    counts.set(receipt.runId, 0);
    for (const job of receipt.jobIds) {
      if (!validId(job) || owner.has(job)) return null;
      owner.set(job, receipt.runId);
    }
  }
  return owner.size === pin.total ? { owner, counts, snapshotId: pin.id, inputVersion: pin.inputVersion } : null;
}

const incomplete = reason => ({ complete: false, reason });

export async function readContributions(pin, current, signal, grants = () => []) {
  const expected = manifest(pin);
  if (!expected) return incomplete("invalid_manifest");
  const { owner, counts, snapshotId, inputVersion } = expected;
  const seen = new Set();
  // Only the granted directory operation may obtain the first snapshot.
  // A replacement with the same label cannot supply a later page.
  let original, pages = 0, offset = 0;
  function pinned() {
    const snapshot = current();
    original ??= snapshot;
    return snapshot === original ? snapshot : null;
  }
  do {
    const page = JSON.parse(await readDirectoryPage(pinned, snapshotId, offset, signal, { grants }));
    signal.throwIfAborted();
    pages++;
    for (const row of page.rows) {
      if (!validId(row?.jobId)) return incomplete("missing_job");
      if (seen.has(row.jobId)) return incomplete("duplicate_job");
      if (!owner.has(row.jobId)) return incomplete("unexpected_job");
      if (row.inputVersion !== inputVersion) return incomplete("input_mismatch");
      if (owner.get(row.jobId) !== row.sourceRunId) return incomplete("source_mismatch");
      seen.add(row.jobId);
      counts.set(row.sourceRunId, counts.get(row.sourceRunId) + 1);
    }
    offset = page.nextOffset;
    if (offset !== null && (offset !== seen.size || seen.size >= owner.size))
      return incomplete("unexpected_job");
  } while (offset !== null);
  if (seen.size !== owner.size) return incomplete("missing_job");
  // The final page crossed an await. Check the local grant and publication
  // pointer once more before handing the combined counts to the caller.
  requireDirectoryRead(grants, signal);
  if (pinned() !== original) throw new Error("snapshot_expired");
  requireDirectoryRead(grants, signal);
  return { complete: true, contributions: Array.from(counts, ([runId, count]) => ({ runId, count })), pages };
}

if (import.meta.main) {
  const { readFile } = await import("node:fs/promises");
  const { snapshot, rows } = JSON.parse(await readFile(new URL(
    "../../../fixtures/application-operations/batch-evidence.json", import.meta.url)));
  function review(change) {
    const copy = structuredClone(rows);
    change?.(copy);
    const directory = Object.freeze({ id: snapshot.id, rows: Object.freeze(copy.map(Object.freeze)) });
    return readContributions(snapshot, () => directory, AbortSignal.timeout(10000), () => ["reports.read"]);
  }
  console.log(JSON.stringify({
    accepted: await review(),
    duplicate: await review(data => { data[1] = data[0]; }),
    missing: await review(data => { delete data[2].jobId; }),
    wrongVersion: await review(data => { data[3].inputVersion = "earlier"; }),
    swapped: await review(data => { data[0].sourceRunId = "B"; data[2].sourceRunId = "A"; }),
  }, null, 2));
}
