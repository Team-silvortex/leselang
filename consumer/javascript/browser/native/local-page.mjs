// One local invitation opens one document. Only that origin can use the
// independent channel, with bounded UTF-8 bodies and one request at a time.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

export async function servePairedPage(template, operations, limit, handle, attributes = "") {
  const invitation = "/" + randomUUID(), channel = "/" + randomUUID();
  const html = (await readFile(template, "utf8")).replace("<!--native-pair-->",
    `<meta id="native-pair" data-channel="${channel}"${attributes}>`);
  let origin, opened = false, busy = false;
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
    if (!operations.includes(op)) return reply(404);
    if (req.headers.origin !== origin || req.headers["content-type"] !== "text/plain") return reply(403);
    if (busy) return reply(409);
    busy = true;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > limit) return reply(413);
        chunks.push(chunk);
      }
      const body = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
      await handle(op, body, res, reply);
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
      await closing;
    },
  };
}
