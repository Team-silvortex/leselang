import { createHash, randomUUID } from "node:crypto";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { createOperationRegistry } from "@leselang/bridge/operations";
import { worker } from "./operations.mjs";

const PAGE_BYTES = 4096;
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

export async function assembleReport(summary, readPage, signal) {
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
  for (let i = 0; i < pages; i++) {
    const page = await readPage(id, i, signal);
    signal.throwIfAborted();
    if (page === null) throw new Error("snapshot_expired");
    if (typeof page !== "string" || !page.length) throw new Error("page_missing");
    const size = Buffer.byteLength(page);
    bytes += size;
    if (size > PAGE_BYTES || bytes > expectedBytes || !page.isWellFormed()) throw new Error("invalid_report_page");
    parts.push(page);
  }
  const body = parts.join("");
  if (bytes !== expectedBytes || digest(body) !== sha256) throw new Error("report_digest_mismatch");
  return body;
}

const summarySource = "fn main() = reports.summary()";
const pageSource = "fn main(id: string, index: string) = reports.page(id: id, index: index)";

// Each program reads exactly one owner value. Its verification evidence lives for that run.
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

export function openReportReader(store, { grants = () => [], executable = process.platform === "win32" ? worker + ".exe" : worker } = {}) {
  const lifetime = new AbortController();
  async function run(args, signal, sessions) {
    const read = prepareReportRead(store, args);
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
    } finally {
      host.close();
    }
  }
  async function read(signal, sessions) {
    const live = AbortSignal.any([lifetime.signal, signal]);
    const summary = JSON.parse(await run({}, live, sessions));
    const body = await assembleReport(summary, (id, index) => run({ id, index: String(index) }, live, sessions), live);
    live.throwIfAborted();
    const current = grants();
    if (!Array.isArray(current) || !current.includes("reports.read")) throw new Error("report_read_withheld");
    live.throwIfAborted();
    return body;
  }
  return {
    read(signal) { return read(signal); },
    async readProfiled(signal) {
      const sessions = [];
      return { body: await read(signal, sessions), sessions };
    },
    close() { lifetime.abort(); },
  };
}
