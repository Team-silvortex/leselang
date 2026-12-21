import { connectPage } from "../workflow/page-link.mjs";

const get = id => document.getElementById(id);
const frame = document.querySelector("iframe");
const channel = get("native-pair").dataset.channel;
const key = crypto.randomUUID();
const lifetime = new AbortController();
const signal = lifetime.signal;

function bindPort(port, live, retire) {
  function close() {
    if (signal.aborted) return;
    lifetime.abort();
    port.postMessage({ kind: "close" });
    port.close();
    retire();
    get("connection").textContent = "已断开";
    get("pair").disabled = get("leave").disabled = true;
  }
  async function send(method, body) {
    const response = await fetch(channel + "/" + method, { method: "POST", signal,
      headers: { "content-type": "text/plain" }, body, redirect: "error" });
    if (!response.ok) throw new Error("directory_disconnected");
    return response;
  }
  async function open() {
    const response = await send("open", "");
    if (signal.aborted || !live()) return close();
    get("connection").textContent = "已连接";
    let pending = "";
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))) {
      pending += chunk;
      if (pending.length > 1024 * 1024 || !live()) return close();
      let end;
      while ((end = pending.indexOf("\n")) >= 0) {
        const packet = JSON.parse(pending.slice(0, end));
        pending = pending.slice(end + 1);
        if (!["call", "cancel", "close"].includes(packet?.kind)) return close();
        port.postMessage(packet);
      }
    }
    close();
  }
  port.onmessageerror = close;
  port.addEventListener("close", close, { once: true });
  port.onmessage = ({ data }) => {
    if (!live() || data?.kind === "closed") return close();
    void send("reply", JSON.stringify(data)).catch(close);
  };
  window.addEventListener("pagehide", close, { once: true });
  return { close, open };
}

const ready = connectPage(frame, "editor", key, { bindPort, signal });
const template = new TextDecoder("utf-8", { fatal: true }).decode(
  Uint8Array.from(atob(get("participant-template").textContent.trim()), c => c.charCodeAt(0)));
frame.srcdoc = template.replace("<html ", `<html data-workflow-page="editor" data-workflow-key="${key}" `)
  .replace("<!--registered-wasm-->", () => get("lese-wasm-module").outerHTML);
try {
  const link = await ready;
  get("connection").textContent = "等待配对";
  get("pair").disabled = false;
  get("pair").addEventListener("click", event => {
    if (!event.isTrusted || event.currentTarget.disabled || signal.aborted) return;
    get("pair").disabled = true;
    get("leave").disabled = false;
    void link.open().catch(link.close);
  });
  get("leave").addEventListener("click", event => { if (event.isTrusted) link.close(); });
} catch { get("connection").textContent = "编辑器不可用"; }
