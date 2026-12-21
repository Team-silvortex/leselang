// One explicitly launched queue and one draft document per local session.
// Inspection, manual advance and grant changes stay on the private Rust pipe.
import { randomUUID } from "node:crypto";
import { servePairedPage } from "./local-page.mjs";
import { pathToFileURL } from "node:url";
import { readObjectReference } from "@leselang/bridge";
import { openTicketProcess } from "../../agent/ticket-process.mts";
export { startDirectoryEditor } from "../directory/editor-server.mjs";

const template = new URL("../../../../target/browser-wasm/native-draft.html", import.meta.url);

export async function startNativeDraft(queue) {
  const instance = randomUUID(), visit = randomUUID();
  let target, attempt;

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

  const page = await servePairedPage(template, ["pair", "call_ticket", "claim", "discard"], 32768,
    async (op, body, res, reply) => {
      const result = await route(op, body);
      // A disconnected document cannot discard its own undelivered ticket.
      if (op === "call_ticket" && result.ok && res.destroyed) {
        await queue.request({ op: "discard", id: body });
        return;
      }
      reply(200, JSON.stringify(result), "application/json");
    }, ` data-instance="${instance}" data-visit="${visit}"`);
  return { url: page.url, async close() { await Promise.all([page.close(), queue.close()]); } };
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
