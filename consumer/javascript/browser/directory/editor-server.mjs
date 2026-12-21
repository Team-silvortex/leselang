// This one-use loopback page transports the existing page-link messages.
// The directory owner retains the member, the caller and every grant.
import { bindParticipant } from "../../agent/directory/participant.mjs";
import { createPageProxy } from "../workflow/page-link.mjs";
import { servePairedPage } from "../native/local-page.mjs";

const limit = 1024 * 1024;

export async function startDirectoryEditor(directory, { controlled = false } = {}) {
  const file = controlled ? "directory-pair.acceptance.html" : "directory-pair.html";
  const template = new URL("../../../../target/browser-wasm/" + file, import.meta.url);
  const joined = Promise.withResolvers(), retired = Promise.withResolvers();
  let stream, endpoint, member, port, closed = false;
  function retire() {
    if (closed) return;
    closed = true;
    member?.leave();
    endpoint?.close();
    port?.close();
    stream?.end();
    joined.resolve(undefined);
    retired.resolve();
  }

  async function attach(response) {
    stream = response;
    stream.once("close", retire);
    stream.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store",
      "x-content-type-options": "nosniff" });
    stream.flushHeaders();
    const { port1, port2 } = new MessageChannel();
    port = port2;
    port.onmessage = ({ data }) => {
      if (closed) return;
      const line = JSON.stringify(data) + "\n";
      if (Buffer.byteLength(line) > limit) return retire();
      stream.write(line);
    };
    endpoint = createPageProxy(port1, () => !closed, retire);
    try {
      const participant = await bindParticipant("editor", endpoint);
      if (closed) return;
      member = directory.join(participant.manifest, participant.execute);
      joined.resolve(member);
    } catch { retire(); }
  }

  const page = await servePairedPage(template, ["open", "reply"], limit, (op, body, response, reply) => {
    if (closed) return reply(410);
    if (op === "open") {
      if (stream || body) return reply(409);
      // Admission needs the first reply, so release the HTTP request slot.
      void attach(response).catch(retire);
      return;
    }
    if (!stream) return reply(409);
    const packet = JSON.parse(body);
    if (JSON.stringify(packet) !== body || !["result", "error", "closed"].includes(packet?.kind)) {
      return reply(400);
    }
    port.postMessage(packet);
    reply(204);
  });
  return { url: page.url, joined: joined.promise, retired: retired.promise,
    close() { retire(); return page.close(); } };
}
