import { createPageProxy, servePagePort } from "./page-link.mjs";

const protocol = "lese-tab-grant-v1";
const handshakeMs = 20_000;
const invitationPrefix = "#lese-grant=";
const nonce = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const validName = (value) => typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value);

// A file origin is opaque on the wire in some browsers, and "file://" in
// others. Neither serialization identifies a file. The exact new window,
// one-use invitation secret and document-owned channel establish the pair.
function localSender(origin) { return origin === "null" || origin === "file://"; }

export function openTabGrant({ url, page, task, onRetired = () => {} }) {
  const owner = window;
  const target = new URL(url, owner.location.href);
  const sibling = new URL(page + ".html", owner.location.href);
  if (owner.location.protocol !== "file:" || target.protocol !== "file:" ||
      target.host !== sibling.host || target.pathname !== sibling.pathname || target.hash ||
      !validName(page) || !validName(task)) throw new Error("invalid_tab_invitation");
  // A replacement document on either side can inherit a WindowProxy but
  // never both halves of the consumed invitation. Revealing the child's
  // introduction must not let a different opener impersonate the issuer.
  const childKey = crypto.randomUUID();
  const issuerKey = crypto.randomUUID();
  target.hash = invitationPrefix + childKey + "." + issuerKey;
  // One invocation per user gesture. A named browsing context could attach an
  // outstanding workflow to an unrelated replacement window.
  const tab = owner.open(target.href, "_blank");
  if (!tab) throw new Error("popup_blocked");
  const { promise: ready, resolve, reject } = Promise.withResolvers();
  let port, endpoint, retired = false;
  const watch = setInterval(() => { if (tab.closed) retire("closed"); }, 250);
  const handshake = setTimeout(() => retire("timeout"), handshakeMs);
  owner.addEventListener("message", introduce);
  owner.addEventListener("pagehide", close, { once: true });

  function retire(reason) {
    if (retired) return;
    retired = true;
    clearInterval(watch);
    clearTimeout(handshake);
    owner.removeEventListener("message", introduce);
    owner.removeEventListener("pagehide", close);
    port?.removeEventListener("close", lost);
    if (endpoint) endpoint.close();
    else if (port) { port.postMessage({ kind: "close" }); port.close(); }
    reject(new Error(reason));
    onRetired(reason);
  }
  function close() { retire("caller_closed"); }
  function lost() { retire(tab.closed ? "closed" : "link_lost"); }
  function introduce(event) {
    const hello = event.data;
    if (event.source !== tab || !localSender(event.origin) || hello?.protocol !== protocol ||
        hello.kind !== "hello" || hello.page !== page || hello.task !== task ||
        hello.childKey !== childKey || typeof hello.epoch !== "string" || !nonce.test(hello.epoch) ||
        event.ports.length !== 1 || tab.closed) return;
    owner.removeEventListener("message", introduce);
    clearTimeout(handshake);
    port = event.ports[0];
    port.onmessageerror = lost;
    port.addEventListener("close", lost, { once: true });
    port.onmessage = ({ data }) => {
      if (data?.kind === "retired") return retire(["denied", "timeout"].includes(data.reason) ? data.reason : "document_left");
      if (data?.kind !== "granted" || data.epoch !== hello.epoch || tab.closed) return retire("link_lost");
      port.removeEventListener("close", lost);
      endpoint = createPageProxy(port, () => !retired && !tab.closed, (error) => {
        const cause = error.message;
        retire(tab.closed ? "closed" : cause === "page_link_timeout" ? "timeout" :
          cause === "document_left" || cause === "revoked" ? cause : "link_lost");
      });
      resolve(Object.freeze({ ...endpoint, visit: hello.epoch }));
    };
    // The window message proves the local sender origin to the child. Only
    // the original document's port receives the issuer's secret.
    tab.postMessage({ protocol, kind: "issuer", page, task, epoch: hello.epoch }, "*");
    port.postMessage({ kind: "proof", issuerKey, epoch: hello.epoch });
  }
  return Object.freeze({ ready, close });
}

// Remove the invitation before loading the Wasm transport or displaying
// consent. Reload, BFCache return and copied address-bar URLs cannot consume it.
export function takeTabInvitation() {
  const owner = window;
  if (!owner.location.hash.startsWith(invitationPrefix)) throw new Error("invalid_tab_invitation");
  const keys = owner.location.hash.slice(invitationPrefix.length).split(".");
  const url = new URL(owner.location.href);
  url.hash = "";
  owner.history.replaceState(owner.history.state, "", url.href);
  if (owner.location.hash || owner.location.protocol !== "file:" || owner.top !== owner ||
      !owner.opener || keys.length !== 2 || keys[0] === keys[1] ||
      !keys.every((key) => nonce.test(key))) throw new Error("invalid_tab_invitation");
  return { childKey: keys[0], issuerKey: keys[1] };
}

export function mountTabGrant(host, { page, task, label, bind, instance }, { childKey, issuerKey }) {
  const owner = window;
  const opener = owner.opener;
  const epoch = crypto.randomUUID();
  const { port1: port, port2 } = new MessageChannel();
  const outcome = document.getElementById("outcome");
  const form = document.getElementById("agent-form");
  form.hidden = true;
  const group = document.createElement("section");
  const prompt = document.createElement("p");
  prompt.textContent = label;
  group.append(prompt);
  function button(id, text) {
    const element = document.createElement("button");
    element.type = "button";
    element.id = id;
    element.textContent = text;
    group.append(element);
    return element;
  }
  const grant = button("grant-tab", "允许此任务");
  const deny = button("deny-tab", "拒绝");
  const revoke = button("revoke-tab", "撤销授权");
  form.before(group);
  grant.disabled = true;
  revoke.hidden = true;
  outcome.dataset.status = "invited";
  outcome.textContent = "正在核对本地工作流邀请…";
  let originChecked = false, proofChecked = false, closed = false, closeRpc;
  const watch = setInterval(() => { if (opener.closed) retire("closed"); }, 250);
  const handshake = setTimeout(() => retire("timeout"), handshakeMs);

  function cleanup() {
    if (closed) return;
    closed = true;
    clearInterval(watch);
    clearTimeout(handshake);
    owner.removeEventListener("message", identify);
    owner.removeEventListener("pagehide", leave);
    port.removeEventListener("close", leave);
    grant.disabled = deny.disabled = revoke.disabled = true;
    outcome.dataset.status = "retired";
    outcome.textContent = "此文档的工作流授权已结束。";
  }
  function retire(reason) {
    if (closed) return;
    if (closeRpc) { closeRpc(reason); return; }
    cleanup();
    host.close();
    port.postMessage({ kind: "retired", reason });
    port.close();
  }
  function leave() { retire("document_left"); }
  function permitChoice() {
    if (originChecked && proofChecked && !closed) {
      // Pairing has completed; the time for a human decision is unrestricted.
      clearTimeout(handshake);
      grant.disabled = false;
      outcome.textContent = "此授权仅限当前文档，刷新或关闭即失效。";
    }
  }
  function identify(event) {
    const data = event.data;
    if (event.source !== opener || !localSender(event.origin) || data?.protocol !== protocol ||
        data.kind !== "issuer" || data.epoch !== epoch || data.page !== page || data.task !== task) return;
    owner.removeEventListener("message", identify);
    originChecked = true;
    permitChoice();
  }
  port.onmessageerror = leave;
  port.addEventListener("close", leave, { once: true });
  port.onmessage = ({ data }) => {
    if (data?.kind !== "proof" || data.issuerKey !== issuerKey || data.epoch !== epoch || proofChecked) return leave();
    proofChecked = true;
    permitChoice();
  };
  deny.addEventListener("click", (event) => { if (event.isTrusted) retire("denied"); });
  revoke.addEventListener("click", (event) => { if (event.isTrusted) retire("revoked"); });
  grant.addEventListener("click", (event) => {
    if (!event.isTrusted || closed || closeRpc || !originChecked || !proofChecked || opener.closed) return;
    grant.hidden = deny.hidden = true;
    revoke.hidden = false;
    outcome.dataset.status = "granted";
    outcome.textContent = "已允许此工作流使用当前文档。";
    port.postMessage({ kind: "granted", epoch });
    // Until this transition the port handler only admits an invitation proof.
    port.removeEventListener("close", leave);
    const scoped = bind ? bind(host, { instance, visit: epoch, authorized: () => !closed && !opener.closed }) : host;
    closeRpc = servePagePort(scoped, port, cleanup);
  });
  owner.addEventListener("message", identify);
  owner.addEventListener("pagehide", leave, { once: true });
  opener.postMessage({ protocol, kind: "hello", page, task, epoch, childKey }, "*", [port2]);
}
