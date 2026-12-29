import { AgentSession, createSemanticProvider } from "@leselang/bridge";
import { openGuiScope } from "../../../agent/directory/participant.mjs";
import { handbackSemantics } from "../../../agent/draft-decision.mjs";

// Local consent never reopens the directory port or forwards the new title.
export function bindHandback({ draft, captureHandback }, retire, makeTransport, decorate) {
  const button = document.getElementById("handback");
  const status = document.getElementById("handback-status");
  const lifetime = new AbortController();
  let active;
  function show(state, message) {
    button.hidden = state === "manual";
    button.disabled = state !== "ready";
    status.dataset.status = state;
    status.textContent = message;
  }
  function stop() {
    const previous = active;
    active = undefined;
    previous?.session?.cancel();
  }
  function takeOver(event) {
    if (!event.isTrusted) return;
    retire("revoked");
    stop();
    if (event.type === "input") show("ready", "原交接已结束。助手仅在本页处理当前标题。");
    else show("manual", "已切换为手动保存。请核对下方记录。");
  }
  const options = { capture: true, signal: lifetime.signal };
  document.getElementById("draft-title").addEventListener("input", takeOver, options);
  document.getElementById("save").addEventListener("click", takeOver, options);
  button.addEventListener("click", async event => {
    if (!event.isTrusted || button.disabled || active) return;
    const turn = {};
    active = turn;
    show("running", "正在核对当前草稿…");
    let host;
    let message = "保存结果未确认。请核对记录，助手不会重试。";
    let verified = false;
    try {
      const { goal, write, application, confirmed } = captureHandback();
      // The text field counts UTF-16 units. The task accepts 4096 UTF-8 bytes.
      if (new TextEncoder().encode(goal).length > 4096) {
        message = "标题过长，本次未提交。可缩短标题后再交还，或手动保存。";
        return;
      }
      if (!write && !confirmed()) message = "上次保存未确认，本次未提交。请核对保存记录。";
      const scope = handbackSemantics(write);
      host = await openGuiScope("editor", application, makeTransport, scope);
      if (active !== turn) return;
      turn.session = new AgentSession({ host: decorate(host), provider: createSemanticProvider() });
      const result = await turn.session.submit(`task ${scope.tasks[0].id}:${goal}`);
      if (active === turn && result.status === "verified" && confirmed()) {
        verified = true;
        message = write ? "已保存并核对当前标题，仅在本页保留。" : "已核对本页的标题，无需重复保存。";
      }
    } catch {
      if (!turn.session) message = "助手未能启动，未提交保存。仍可手动编辑和保存。";
    } finally {
      host?.close();
      if (active === turn) {
        active = undefined;
        show(verified ? "verified" : "unconfirmed", message);
      }
    }
  }, options);
  window.addEventListener("pagehide", () => {
    lifetime.abort();
    stop();
    draft.dispose();
  }, { once: true });
}
