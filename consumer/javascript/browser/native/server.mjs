// One explicitly launched queue and one draft document per local session.
// Inspection, manual advance and grant changes stay on the private Rust pipe.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { readObjectReference } from "@leselang/bridge";
import { openTicketProcess } from "../../agent/ticket-process.mts";

const template = new URL("../../../../target/browser-wasm/native-draft.html", import.meta.url);

export async function startNativeDraft(queue) {
  const instance = randomUUID(), visit = randomUUID();
  const invitation = "/" + randomUUID(), channel = "/" + randomUUID();
  const html = (await readFile(template, "utf8")).replace("<!--native-pair-->",
    `<meta id="native-pair" data-channel="${channel}" data-instance="${instance}" data-visit="${visit}">`);
  let origin, opened = false, busy = false, target, attempt;

  async function route(op, body) {
    if (op === "pair" && !target) {
      target = readObjectReference(body);
      return queue.request({ op, instance, visit, target });
    }
    if (!target || !/^[A-Za-z0-9_-]{1,64}$/.test(body)) throw new Error("invalid_handoff");
    if (op === "call_ticket" && !attempt) {
      attempt = body; // Burn the slot before the child can write.
      return queue.request({ op, id: attempt, target });
    }
    if ((op === "claim" || op === "discard") && body === attempt) return queue.request({ op, id: body });
    return { ok: false, error: "handoff_spent" };
  }

  const server = createServer(async (req, res) => {
    const reply = (status, data = "", type = "text/plain") => {
      res.writeHead(status, { "content-type": type + "; charset=utf-8", "cache-control": "no-store",
        "referrer-policy": "no-referrer", "x-frame-options": "DENY", "x-content-type-options": "nosniff" });
      res.end(data);
    };
    if ("http://" + req.headers.host !== origin) return reply(403);
    if (req.method === "GET" && req.url === invitation) {
      if (opened) return reply(410, "This invitation was consumed. Start a new session.");
      opened = true;
      return reply(200, html, "text/html");
    }
    if (!opened || req.method !== "POST" || !req.url.startsWith(channel + "/")) return reply(404);
    const op = req.url.slice(channel.length + 1);
    if (!["pair", "call_ticket", "claim", "discard"].includes(op)) return reply(404);
    if (req.headers.origin !== origin || req.headers["content-type"] !== "text/plain") return reply(403);
    if (busy) return reply(409);
    busy = true;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > 32768) return reply(413);
        chunks.push(chunk);
      }
      const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      const result = await route(op, body);
      // While this call held the pipe the document could not discard its
      // offer. If it disconnected, retire the undelivered ticket here.
      if (op === "call_ticket" && result.ok && res.destroyed) {
        await queue.request({ op: "discard", id: body });
        return;
      }
      reply(200, JSON.stringify(result), "application/json");
    } catch { reply(400); }
    finally { busy = false; }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  origin = "http://127.0.0.1:" + server.address().port;
  return {
    url: new URL(invitation, origin),
    async close() {
      const closing = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await Promise.all([closing, queue.close()]);
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const queue = openTicketProcess({ allowQueue: process.argv[2] === "--allow-queue" });
  try {
    const app = await startNativeDraft(queue);
    console.log("Open this one-use local invitation in a JSPI-capable browser. Stop with Ctrl+C.");
    console.log(app.url.href);
    for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => app.close());
  } catch (error) { await queue.close(); throw error; }
}
