import { openTabGrant } from "../workflow/tab-grant.mjs";
import { createTicketTransfer } from "./transfer.mjs";
import { ticketOutcomeText } from "../workflow/ticket-workflow.mjs";

const get = (id) => document.getElementById(id);
const run = get("run-workflow");
const outcome = get("workflow-outcome");
const report = get("workflow-report");
const pages = [
  { page: "queue", label: "叫号台", task: "call_ticket", url: "queue.html" },
  { page: "draft", label: "草稿页", task: "save_draft", url: "draft.html" },
];
const reasons = {
  denied: "已拒绝授权", revoked: "已撤销授权", document_left: "原页面已离开",
  closed: "标签页已关闭", caller_closed: "授权已结束", timeout: "请求已超时", link_lost: "连接已中断",
};
let session;
let active;
let closed = false;

function buttons() {
  run.disabled = closed || !!active || !pages.every((page) => page.invitation?.host);
  for (const page of pages) get("open-" + page.page).disabled = closed || !!active || !!page.invitation;
}

function show(status, text) {
  outcome.dataset.status = status;
  outcome.textContent = text;
}

// A captured invitation identifies one document. A stale close or a late
// approval can affect only its own slot, never a replacement workflow.
function invite(page) {
  if (closed || active || page.invitation) return;
  const invitation = {};
  const state = get(page.page + "-state");
  page.invitation = invitation;
  state.textContent = "等待此页授权";
  buttons();

  function retired(reason) {
    if (page.invitation !== invitation) return;
    page.invitation = undefined;
    session = undefined;
    const message = reasons[reason] ?? "连接已中断";
    state.textContent = message;
    if (active) {
      active.loss = page.label + message;
      active.session.cancel();
    } else if (outcome.dataset.status === "idle") {
      show("idle", "等待两个标签页授权");
    }
    buttons();
  }

  try {
    invitation.grant = openTabGrant({
      url: new URL(page.url, location.href), page: page.page, task: page.task, onRetired: retired,
    });
    invitation.grant.ready.then((host) => {
      if (closed || page.invitation !== invitation) { invitation.grant.close(); return; }
      invitation.host = host;
      state.textContent = "已授权";
      buttons();
      if (!run.disabled && outcome.dataset.status === "idle") show("idle", "两个页面均已授权");
    }, (error) => retired(error.message));
  } catch (error) {
    retired(error.message);
    state.textContent = error.message === "popup_blocked"
      ? "请允许启动页打开标签页，再重试"
      : "邀请失败，请从本地文件打开启动页";
  }
}

for (const page of pages) get("open-" + page.page).addEventListener("click", () => invite(page));
run.addEventListener("click", async () => {
  if (closed || active || !pages.every((page) => page.invitation?.host)) return;
  session ??= createTicketTransfer(...pages.map((page) => page.invitation.host));
  const current = { session };
  active = current;
  buttons();
  report.textContent = "";
  show("executing", "正在叫号并验证…");
  try {
    const result = await current.session.submit("叫号并保存");
    if (closed) return;
    report.textContent = JSON.stringify(result, null, 2);
    if (current.loss && result.status !== "verified") {
      const detail = result.possiblePartialEffects ? "已执行的操作可能已生效，请检查页面记录。" : "";
      show(result.status, `${current.loss}，工作流已停止。${detail}`);
    } else {
      show(result.status, ticketOutcomeText(result));
    }
  } catch (error) {
    if (!closed) show("failed", error.message);
  } finally {
    active = undefined;
    buttons();
  }
});

window.addEventListener("pagehide", () => {
  closed = true;
  active?.session.cancel();
  for (const page of pages) page.invitation?.grant?.close();
  buttons();
}, { once: true });
window.addEventListener("pageshow", (event) => {
  if (event.persisted && closed) show("closed", "连接已结束。重新加载启动页后可开始新工作流。");
});
