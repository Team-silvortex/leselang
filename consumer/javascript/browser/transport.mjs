const sameEndpoint = (a, b) => a.window === b.window && a.epoch === b.epoch;
const sameScope = (a, b) => sameEndpoint(a, b) && a.session === b.session;

async function send(path, options) {
  const response = await fetch(path, { ...options, mode: "same-origin", redirect: "error" });
  if (!response.ok) throw new Error(`browser_relay_${response.status}`);
  return response;
}

// Keep the worker report inside a string, including its exact integer text.
async function readRun(response, onRequest, signal) {
  const reader = response.body.pipeThrough(new TextDecoderStream("utf-8", { fatal: true }), { signal }).getReader();
  let buffer = "";
  let report;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      buffer += value;
      let lf;
      while ((lf = buffer.indexOf("\n")) !== -1) {
        signal.throwIfAborted();
        if (lf > 512 * 1024 || report !== undefined) throw new Error("invalid_relay_stream");
        const frame = JSON.parse(buffer.slice(0, lf));
        buffer = buffer.slice(lf + 1);
        if (frame.kind === "request") onRequest(frame.request);
        else if (frame.kind === "report" && typeof frame.report === "string") report = frame.report;
        else throw new Error("worker_execution_failed");
      }
      if (buffer.length > 512 * 1024) throw new Error("oversized_relay_frame");
    }
    if (buffer.length || report === undefined) throw new Error("incomplete_relay_stream");
    return report;
  } finally { reader.releaseLock(); }
}

/** Browser side of the registered transport for this page's scoped requests. */
export function createBrowserTransport() {
  let active;
  return {
    async describe(signal) {
      return (await send("/api/catalog", { signal })).text();
    },
    async execute(run, signal) {
      signal.throwIfAborted();
      if (active) throw new Error("browser_relay_busy");
      const controller = new AbortController();
      const lifetime = AbortSignal.any([controller.signal, signal]);
      const current = { scope: run.scope, controller, lifetime, token: null, acknowledgements: [] };
      active = current;
      const interrupt = () => {
        // Close the host's pending commit gate before fetch/stream cleanup settles.
        try { Promise.resolve(run.onInterrupted?.()).catch(() => {}); }
        catch { /* Keep the original interruption. */ }
      };
      lifetime.addEventListener("abort", interrupt, { once: true });
      try {
        const response = await send("/api/run", {
          method: "POST",
          signal: lifetime,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope: run.scope, source: run.source, arguments: run.arguments, inputMode: run.inputMode }),
        });
        current.token = response.headers.get("x-lese-run");
        if (!current.token) throw new Error("missing_relay_run");
        const report = await readRun(response, run.onRequest, lifetime);
        // The report and the last reply's HTTP acknowledgement use different
        // connections. Settle both before the host detaches its Bridge.
        await Promise.all(current.acknowledgements);
        lifetime.throwIfAborted();
        return report;
      } catch (error) {
        lifetime.throwIfAborted();
        controller.abort();
        throw error;
      } finally {
        lifetime.removeEventListener("abort", interrupt);
        controller.abort();
        active = undefined;
      }
    },
    async reply(reply) {
      const current = active;
      if (!current?.token || !sameScope(reply, current.scope)) throw new Error("browser_relay_foreign_reply");
      const acknowledgement = send("/api/reply", {
        method: "POST",
        signal: current.lifetime,
        headers: { "content-type": "application/json", "x-lese-run": current.token },
        body: JSON.stringify(reply),
      }).then(() => {});
      current.acknowledgements.push(acknowledgement);
      await acknowledgement;
    },
    cancel(scope) {
      if (active && sameScope(active.scope, scope)) active.controller.abort();
    },
    close(endpoint) {
      if (active && sameEndpoint(active.scope, endpoint)) active.controller.abort();
    },
  };
}
