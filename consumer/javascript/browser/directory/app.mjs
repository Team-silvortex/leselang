import { createHostDirectory } from "../../agent/directory/directory.mjs";
import { bindParticipant } from "../../agent/directory/participant.mjs";
import { prepareSave } from "../../agent/directory/transfer.mjs";
import { connectPage } from "../workflow/page-link.mjs";
import { mountTrace } from "./trace.mjs";

const get = id => document.getElementById(id);
const tracing = new URL(location.href).searchParams.get("trace") === "1";
const { agent, join } = createHostDirectory({ log: tracing && mountTrace() });
const approvals = new Map(), participants = new Set(), selected = new Map();
const labels = { catalog: "资源目录", service: "状态服务", editor: "编辑器" };
const errors = {
  not_found: "缺少参与应用或原实例已退出，请加入或重新选用实例。",
  permission_denied: "请先授权每个参与实例。",
  ambiguous: "存在多个匹配的实例。请点选要使用的实例，再准备交接。",
  dependency_retired: "原实例或授权已失效，任务已停止。请重新核对现场。",
  caller_cancelled: "选用的实例已改变，原任务已停止。请重新准备交接。",
  service_not_ready: "服务尚未就绪，已停止交接。",
};
const template = new TextDecoder("utf-8", { fatal: true }).decode(
  Uint8Array.from(atob(get("participant-template").textContent.trim()), c => c.charCodeAt(0)));

function refresh() {
  get("count").textContent = String(participants.size);
  const cards = get("participants").querySelectorAll('[data-state="ready"]');
  const counts = new Map();
  for (const { dataset: { host } } of cards) counts.set(host, (counts.get(host) ?? 0) + 1);
  for (const card of cards) {
    const { host, instance } = card.dataset;
    const pick = card.querySelector(".pick");
    const chosen = selected.get(host) === instance;
    // A departed selection stays unresolved until the operator selects again.
    pick.hidden = counts.get(host) === 1 && (!selected.has(host) || chosen);
    pick.setAttribute("aria-pressed", String(chosen));
    pick.textContent = chosen ? "已选用" : "选用";
  }
}
function button(target, action) {
  target.addEventListener("click", event => {
    if (event.isTrusted && !target.disabled) action();
  });
}

async function add(name, replace) {
  const card = get("card").content.firstElementChild.cloneNode(true);
  card.dataset.host = name;
  const item = selector => card.querySelector(selector);
  const frame = item("iframe"), grant = item(".approve"), address = item(".address");
  const task = name === "editor" ? "save_draft" : "inspect";
  item("h2").textContent = frame.title = labels[name];
  address.textContent = "正在读取能力目录…";
  card.dataset.state = "joining";
  if (replace) replace.replaceWith(card);
  else get("participants").append(card);

  const joining = new AbortController();
  let retired = false, member, endpoint, reference;
  function retire() {
    if (retired) return;
    retired = true;
    joining.abort();
    card.dataset.state = "retired";
    card.dataset.granted = "false";
    item(".pick").hidden = true;
    grant.disabled = true;
    grant.textContent = "已断开";
    address.textContent = name === "editor" ? "远程交接已结束" : "原实例已失效";
    if (member) {
      approvals.delete(member.instance);
      member.leave();
    }
    participants.delete(retire);
    endpoint?.close();
    refresh();
  }
  button(item(".leave"), () => { retire(); card.remove(); });
  button(item(".restart"), () => { retire(); void add(name, card); });
  button(item(".pick"), () => {
    if (!member || retired) return;
    if (prepared?.references.some(ref => ref.host === name && ref.instance !== member.instance)) prepared.cancel();
    selected.set(name, member.instance);
    refresh();
  });
  function render() {
    const approved = approvals.has(member.instance);
    card.dataset.granted = String(approved);
    grant.textContent = approved ? "撤销授权" : name === "editor" ? "授权保存" : "授权读取";
    address.textContent = name + "." + reference.object + " · " + task;
  }
  button(grant, () => {
    const existing = approvals.get(member.instance);
    if (existing) {
      approvals.delete(member.instance);
      existing.revoke();
      reference = member.revisit(reference.object);
    } else {
      approvals.set(member.instance, member.grant(reference, task));
    }
    render();
  });

  try {
    const key = crypto.randomUUID();
    const ready = connectPage(frame, name, key, { onRetired: retire, signal: joining.signal });
    frame.srcdoc = template
      .replace("<html ", () => `<html data-workflow-page="${name}" data-workflow-key="${key}" `)
      .replace("<!--registered-wasm-->", () => get("lese-wasm-module").outerHTML);
    endpoint = await ready;
    if (retired) { endpoint.close(); return; }
    const { manifest, execute } = await bindParticipant(name, endpoint);
    if (retired) return;
    member = join(manifest, execute);
    participants.add(retire);
    reference = agent.resolve({ instance: member.instance, task });
    card.dataset.instance = member.instance;
    item("code").textContent = member.instance.slice(0, 8);
    card.dataset.state = "ready";
    grant.disabled = false;
    render();
    refresh();
  } catch {
    if (retired) return;
    retire();
    address.textContent = "连接失败，请检查浏览器是否支持 JSPI。";
  }
}

function show(status, text, report) {
  get("outcome").dataset.status = status;
  get("outcome").textContent = text;
  get("report").textContent = JSON.stringify(report, null, 2);
}

for (const name of Object.keys(labels)) button(get("join-" + name), () => void add(name));
let prepared;
button(get("prepare"), () => {
  prepared = undefined;
  get("run").disabled = true;
  try {
    prepared = prepareSave(agent, approvals, selected);
    get("run").disabled = false;
    const ids = prepared.references.map(ref => ref.instance.slice(0, 8));
    show("prepared", "已固定本次实例 · " + ids.join(" → "), prepared.references);
  } catch ({ message: error }) {
    show("rejected", errors[error] ?? "无法准备交接。", { error });
  }
});
button(get("run"), async () => {
  const current = prepared;
  get("prepare").disabled = get("run").disabled = true;
  show("executing", "正在执行并核对…", current.references);
  try {
    const result = await current.run();
    let message = result.status === "verified" ? "保存已验证 · " + result.steps.at(-1).result.value
      : errors[result.error] ?? "交接未确认。";
    if (result.possiblePartialEffects) message += " 请检查已经发生的操作。";
    show(result.status, message, result);
  } finally {
    prepared = undefined;
    get("prepare").disabled = false;
  }
});
window.addEventListener("pagehide", () => {
  for (const retire of participants) retire();
}, { once: true });
await Promise.all([add("catalog"), add("editor")]);
