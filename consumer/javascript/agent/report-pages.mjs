import { createHash, randomUUID } from "node:crypto";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "./worker.mjs";

const PAGE_BYTES = 4096;
const MAX_PAGES_PER_SESSION = 8;
const MAX_PAGES = 64; // Local retention policy for this reference application.
const digest = text => createHash("sha256").update(text).digest("hex");

export function createReportStore() {
  let pages = [], summary = null;
  return {
    publish(text) {
      if (typeof text !== "string" || Buffer.byteLength(text) > MAX_PAGES * PAGE_BYTES || !text.isWellFormed()) {
        throw new Error("invalid_report");
      }
      const encoded = Buffer.from(text);
      const next = [];
      for (let start = 0; start < encoded.length;) {
        if (next.length === MAX_PAGES) throw new Error("too_many_report_pages");
        let end = Math.min(start + PAGE_BYTES, encoded.length);
        // A UTF-8 continuation byte belongs to the character on its left.
        while (end < encoded.length && (encoded[end] & 0xc0) === 0x80) end--;
        next.push(encoded.toString("utf8", start, end));
        start = end;
      }
      summary = Object.freeze({ id: randomUUID(), pages: next.length, bytes: encoded.length, sha256: digest(encoded) });
      pages = next;
    },
    summary: () => summary,
    page(id, index) {
      if (!summary || id !== summary.id) return null;
      if (!Number.isSafeInteger(index) || index < 0 || index >= pages.length) throw new Error("page_missing");
      return pages[index];
    },
  };
}

function reportAssembly(summary, signal) {
  signal.throwIfAborted();
  const { id, pages, bytes: expectedBytes, sha256 } = summary ?? {};
  if (typeof id !== "string" || !id || Buffer.byteLength(id) > PAGE_BYTES ||
      !Number.isSafeInteger(pages) || pages < 0 || pages > MAX_PAGES ||
      !Number.isSafeInteger(expectedBytes) || expectedBytes < pages || expectedBytes > pages * PAGE_BYTES ||
      typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("invalid_report_summary");
  }
  const parts = [];
  let bytes = 0;
  function append(page) {
    signal.throwIfAborted();
    if (page === null) throw new Error("snapshot_expired");
    if (typeof page !== "string" || !page.length) throw new Error("page_missing");
    const size = Buffer.byteLength(page);
    if (size > PAGE_BYTES || bytes + size > expectedBytes || !page.isWellFormed()) throw new Error("invalid_report_page");
    bytes += size;
    parts.push(page);
  }
  function finish() {
    signal.throwIfAborted();
    const body = parts.join("");
    if (parts.length !== pages || bytes !== expectedBytes || digest(body) !== sha256) throw new Error("report_digest_mismatch");
    return body;
  }
  return { id, pages, append, finish };
}

export async function assembleReport(summary, readPage, signal) {
  const report = reportAssembly(summary, signal);
  try {
    for (let i = 0; i < report.pages; i++) report.append(await readPage(report.id, i, signal));
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  }
  return report.finish();
}

const summarySource = "fn main() = reports.summary()";
const pageSource = "fn main(id: string, index: string) = reports.page(id: id, index: index)";

// Synchronous owner callbacks can end the visit even when they throw.
function checkOwner(signal, check) {
  signal.throwIfAborted();
  try { return check(); }
  finally { signal.throwIfAborted(); }
}

function requireRead(grants, signal, denied, isCurrent) {
  function requireGrant() {
    const allowed = checkOwner(signal, grants);
    if (!Array.isArray(allowed) || !allowed.includes("reports.read")) throw new Error(denied);
  }
  requireGrant();
  if (isCurrent) {
    if (!checkOwner(signal, isCurrent)) throw new Error("snapshot_expired");
    // The publication check can itself retire the grant.
    requireGrant();
  }
}

export function requireDirectoryRead(grants, signal, isCurrent) {
  requireRead(grants, signal, "directory_read_withheld", isCurrent);
}

// The owner supplies an immutable directory with a unique snapshot ID and
// validated JSON rows. A page carries the ID, cursor and whole rows together.
export async function readDirectoryPage(current, id, offset, signal, {
  grants = () => [], executable = process.platform === "win32" ? worker + ".exe" : worker,
} = {}) {
  const { registry, plan, verify, isCurrent } = prepareDirectoryRead(current, id, offset);
  const host = createNodeOperationHost({ executable, profile: "lese.operations", registry, grants, verify });
  try {
    const raw = await host.execute(plan, signal);
    const verified = await host.verify(raw, plan, signal);
    signal.throwIfAborted();
    if (!verified) throw new Error("unverified_directory");
    // Publication may change while the host is returning the verification result.
    requireDirectoryRead(grants, signal, isCurrent);
    return JSON.parse(raw).result.value;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally { host.close(); }
}

export function prepareDirectoryRead(current, id, offset) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("invalid_directory_offset");
  const encode = (rows, nextOffset) => JSON.stringify({ id, offset, rows, nextOffset });
  if (typeof id !== "string" || !id || id.length > PAGE_BYTES || !id.isWellFormed() ||
      Buffer.byteLength(encode([], null)) > PAGE_BYTES) throw new Error("invalid_directory_id");
  const plan = { source: `fn main(id: string) = reports.directory(id: id, offset: ${offset})`,
    arguments: { id }, summary: "Read a report directory page" };
  let snapshot, text;
  const registry = createOperationRegistry([{
    name: "reports.directory", parameters: { id: "string", offset: "integer" }, result: "string", capability: "reports.read",
    handle(actual, context) {
      if (snapshot || actual.id !== id || actual.offset !== BigInt(offset)) context.interrupt("unexpected_page");
      snapshot = current();
      if (!snapshot || snapshot.id !== id) context.interrupt("snapshot_changed");
      if (offset !== 0 && offset >= snapshot.rows.length) context.interrupt("invalid_offset");
      const { rows } = snapshot;
      // Count each row once, including separators and the actual next cursor.
      // The empty array already accounts for the two brackets in every page.
      let end = offset, rowBytes = 0;
      while (end < rows.length) {
        rowBytes += Buffer.byteLength(JSON.stringify(rows[end])) + (end === offset ? 0 : 1);
        const next = end + 1 === rows.length ? null : end + 1;
        if (rowBytes + Buffer.byteLength(encode([], next)) > PAGE_BYTES) break;
        end++;
      }
      if (end === offset && rows.length) context.interrupt("row_too_large");
      text = encode(rows.slice(offset, end), end === rows.length ? null : end);
      return text;
    },
  }]);
  const isCurrent = () => !!snapshot && current() === snapshot;
  return { registry, plan, isCurrent, verify({ report }) {
    return isCurrent() && report.effects === 1 &&
      report.result.type === "string" && report.result.value === text;
  } };
}

// A manifest or a single page can return its owner value directly.
export function prepareReportRead(store, args) {
  const { id, index } = args;
  const isPage = id !== undefined;
  const operation = isPage
    ? { name: "reports.page", parameters: { id: "string", index: "string" }, result: "optional_string" }
    : { name: "reports.summary", parameters: {}, result: "string" };
  const plan = { source: isPage ? pageSource : summarySource, arguments: args, inputMode: "named_strings",
    summary: "Read the published report" };
  let ownerValue;
  const registry = createOperationRegistry([{ ...operation, capability: "reports.read",
    handle(actual) {
      if (ownerValue !== undefined) throw new Error("duplicate_report_read");
      if (isPage && (actual.id !== id || actual.index !== index)) throw new Error("unexpected_report_page");
      ownerValue = isPage ? store.page(id, Number(index)) : JSON.stringify(store.summary());
      return ownerValue;
    } }]);
  return { plan, registry, verify({ report }) {
    return ownerValue !== undefined && report.effects === 1 &&
      report.result.type === operation.result && report.result.value === ownerValue;
  } };
}

// Each continuation carries the VM's previous result. The snapshot and evidence
// belong to this program, even when another read is using the same store.
export function prepareReportBatch(store, id, first, count, append) {
  if (!Number.isSafeInteger(first) || first < 0 || !Number.isInteger(count) ||
      count < 2 || count > MAX_PAGES_PER_SESSION || first + count > MAX_PAGES) throw new Error("invalid_report_batch");
  let body;
  for (let offset = count - 1; offset >= 0; offset--) {
    const index = first + offset;
    const call = offset === 0 ? `reports.page(id: id, index: "${index}")`
      : `reports.next(index: "${index}", previous: p${offset - 1})`;
    body = body === undefined ? call : `bind(p${offset}: ${call}, body: ${body})`;
  }
  const plan = { source: `fn main(id: string) = ${body}`, arguments: { id }, inputMode: "named_strings",
    summary: "Read numbered pages of the published report" };
  let cursor = first, previous, pageError;
  function nextPage() {
    previous = store.page(id, cursor);
    cursor++;
    return previous;
  }
  const registry = createOperationRegistry([
    { name: "reports.page", parameters: { id: "string", index: "string" }, result: "optional_string", capability: "reports.read",
      handle(actual) {
        if (cursor !== first || actual.id !== id || actual.index !== String(first)) throw new Error("unexpected_report_page");
        return nextPage();
      } },
    { name: "reports.next", parameters: { index: "string", previous: "optional_string" }, result: "optional_string", capability: "reports.read",
      handle(actual) {
        if (cursor === first || cursor >= first + count || actual.index !== String(cursor) || actual.previous !== previous) {
          throw new Error("unexpected_report_page");
        }
        // Stop before the next owner read. The transport masks handler errors,
        // so retain the local validation failure for the report reader.
        try { append(previous); } catch (error) { pageError = error; throw error; }
        return nextPage();
      } },
  ]);
  return { plan, registry, get pageError() { return pageError; }, verify({ report }) {
    return cursor === first + count && report.effects === count &&
      report.result.type === "optional_string" && report.result.value === previous;
  } };
}

export function openReportReader(store, { grants = () => [], executable = process.platform === "win32" ? worker + ".exe" : worker,
  pagesPerSession = MAX_PAGES_PER_SESSION } = {}) {
  if (!Number.isInteger(pagesPerSession) || pagesPerSession < 1 || pagesPerSession > MAX_PAGES_PER_SESSION) {
    throw new Error("invalid_pages_per_session");
  }
  const lifetime = new AbortController();
  async function run(read, signal, sessions) {
    const host = createNodeOperationHost({ executable, profile: "lese.operations", registry: read.registry,
      grants, verify: read.verify });
    try {
      let execution = null;
      const raw = sessions
        ? await host.executeProfiled(read.plan, signal, sample => { execution = sample; })
        : await host.execute(read.plan, signal);
      const start = sessions ? process.hrtime.bigint() : undefined;
      const verified = await host.verify(raw, read.plan, signal);
      if (sessions) sessions.push({ execution, verify_ns: Number(process.hrtime.bigint() - start) });
      if (!verified) throw new Error("unverified_report_read");
      return JSON.parse(raw).result.value;
    } catch (error) {
      signal.throwIfAborted();
      throw read.pageError ?? error;
    } finally {
      host.close();
    }
  }
  async function read(signal, selection, sessions) {
    // Pin the ID before the first await. Concurrent calls may target different snapshots.
    const expectedId = selection?.snapshotId;
    const live = AbortSignal.any([lifetime.signal, signal]);
    const summary = JSON.parse(await run(prepareReportRead(store, {}), live, sessions));
    const report = reportAssembly(summary, live);
    if (selection !== undefined && report.id !== expectedId) throw new Error("snapshot_expired");
    for (let first = 0; first < report.pages; first += pagesPerSession) {
      const count = Math.min(pagesPerSession, report.pages - first);
      const batch = count === 1 ? prepareReportRead(store, { id: report.id, index: String(first) })
        : prepareReportBatch(store, report.id, first, count, report.append);
      report.append(await run(batch, live, sessions));
    }
    // No subsequent page can detect retirement after an empty manifest or the final page.
    requireRead(grants, live, "report_read_withheld",
      selection === undefined ? undefined : () => store.summary()?.id === expectedId);
    return report.finish();
  }
  return {
    read(signal, selection) { return read(signal, selection); },
    async readProfiled(signal, selection) {
      const sessions = [];
      return { body: await read(signal, selection, sessions), sessions };
    },
    close() { lifetime.abort(); },
  };
}
