import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath, pathToFileURL } from "node:url";
import { prepareSemanticCatalog } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { createDraftCatalog, draftTaskId } from "./catalog.mjs";

const workerName = process.platform === "win32" ? "leselang-agent-worker.exe" : "leselang-agent-worker";
const defaultWorker = fileURLToPath(new URL(`../../../target/lean/${workerName}`, import.meta.url));
const sdkRoot = new URL(".", import.meta.resolve("@leselang/bridge"));
const pageFiles = new Set(["/index.html", "/style.css", "/app.mjs", "/agent-form.mjs", "/transport.mjs", "/catalog.mjs",
  "/draft-config.mjs", "/workflow/ticket-handoff.mjs"]);
const sdkFile = /^\/sdk\/(?:index|bridge|verification|native-promise|(?:agent|providers|semantics|dom)\/[a-z-]+)\.js$/;
const label = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(s);
const sameScope = (a, b) => a?.window === b.window && a?.epoch === b.epoch && a?.session === b.session;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function readJson(request) {
  const parts = [];
  let length = 0;
  for await (const part of request) {
    length += part.length;
    if (length > 128 * 1024) throw new HttpError(413, "request_too_large");
    parts.push(part);
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts, length)));
  } catch { throw new HttpError(400, "invalid_json"); }
}

async function asset(path, response) {
  const file = path === "/" ? "/index.html" : path;
  let url;
  if (pageFiles.has(file)) url = new URL(file.slice(1), import.meta.url);
  else if (sdkFile.test(file)) url = new URL(file.slice("/sdk/".length), sdkRoot);
  else throw new HttpError(404, "not_found");
  let bytes;
  try { bytes = await readFile(url); }
  catch (error) { if (error.code === "ENOENT") throw new HttpError(404, "not_found"); throw error; }
  const type = file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" : "text/javascript";
  response.writeHead(200, { "content-type": `${type}; charset=utf-8` }).end(bytes);
}

/** A local page owns its DOM. Each admitted run owns one native worker and one response stream. */
export async function startBrowserConsumer({ executable = defaultWorker, port = 0 } = {}) {
  const worker = () => createNodeAgentTransport({ executable, catalog: createDraftCatalog, executionReports: "v1" });
  const rawCatalog = await worker().describe(new AbortController().signal);
  const catalog = prepareSemanticCatalog(rawCatalog, { executionReports: "v1" });
  let origin;
  let active;

  async function execute(run, response) {
    if (active) throw new HttpError(409, "run_busy");
    const scope = run?.scope;
    if (!scope || ![scope.window, scope.epoch, scope.session].every(label)) {
      throw new HttpError(400, "invalid_scope");
    }
    let plan;
    try { plan = catalog.prepare(draftTaskId, run.arguments).plan; }
    catch { throw new HttpError(400, "invalid_task_arguments"); }
    if (plan.source !== run.source || plan.inputMode !== run.inputMode) throw new HttpError(400, "undeclared_plan");
    const controller = new AbortController();
    const current = { token: randomUUID(), scope, transport: worker(), controller, pending: null };
    active = current;
    // Disconnecting the streaming request retires only this worker.
    const abort = () => controller.abort();
    response.once("close", abort);
    const frame = (data) => JSON.stringify(data) + "\n";
    try {
      response.writeHead(200, { "content-type": "application/x-ndjson", "x-lese-run": current.token });
      response.flushHeaders();
      const report = await current.transport.execute({
        scope, source: plan.source, arguments: plan.arguments, inputMode: plan.inputMode,
        onRequest(request) {
          current.pending = request.request_id;
          response.write(frame({ kind: "request", request }));
        },
      }, controller.signal);
      response.end(frame({ kind: "report", report }));
    } catch {
      if (!response.destroyed) response.end(frame({ kind: "error", error: "worker_execution_failed" }));
    } finally {
      response.off("close", abort);
      current.transport.close(scope);
      active = undefined;
    }
  }

  async function handle(request, response) {
    if (`http://${request.headers.host}` !== origin) throw new HttpError(403, "foreign_host");
    const path = request.url.split("?")[0];
    if (request.method === "GET") {
      if (path === "/api/catalog") {
        response.writeHead(200, { "content-type": "application/json" }).end(rawCatalog);
      } else await asset(path, response);
      return;
    }
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed");
    if (request.headers.origin !== origin) throw new HttpError(403, "foreign_origin");
    if (request.headers["content-type"] !== "application/json") throw new HttpError(415, "expected_json");
    if (path !== "/api/run" && path !== "/api/reply") throw new HttpError(404, "not_found");
    const body = await readJson(request);
    if (response.destroyed) return;
    if (path === "/api/run") return execute(body, response);
    const run = active;
    if (!run || run.controller.signal.aborted || request.headers["x-lese-run"] !== run.token
      || !sameScope(body, run.scope) || run.pending === null || body.request_id !== run.pending) {
      throw new HttpError(409, "foreign_or_stale_reply");
    }
    run.pending = null;
    await run.transport.reply(body);
    response.writeHead(204).end();
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("x-frame-options", "DENY");
    handle(request, response).catch((error) => {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      response.writeHead(error.status ?? 500, { "content-type": "text/plain" });
      response.end(error instanceof HttpError ? error.message : "relay_failed");
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      origin = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
  return {
    url: origin + "/",
    async close() {
      active?.controller.abort();
      const stopped = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await stopped;
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startBrowserConsumer();
  console.log(`LeseLang draft Consumer: ${server.url}`);
  process.once("SIGINT", () => server.close());
  process.once("SIGTERM", () => server.close());
}
