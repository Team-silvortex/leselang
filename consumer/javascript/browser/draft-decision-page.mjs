// Bootstrap for draft-decision.acceptance.html only. Production tabs retain their original grants.
import { AgentWorkflowSession, createDynamicRegisteredApplication, createRegisteredAgentHost } from "@leselang/bridge";
import { createDomTextControl, createDomButtonControl } from "@leselang/bridge/dom";
import { decisionDraftSemantics, draftAgent } from "../agent/draft-decision.mjs";
import { loadPageWasm } from "./agent-form.mjs";

const byId = id => document.getElementById(id);
const input = byId("draft-title"), savedTitle = byId("saved-title"), receipt = byId("acknowledgement");
const count = byId("save-count");
const model = { title: input.value, savedTitle: savedTitle.textContent, receipt: receipt.textContent, saves: 0 };
const view = () => ({ title: input.value, savedTitle: savedTitle.textContent, receipt: receipt.textContent });
const field = (title, value, editable = false) => ({ role: "text_field", title, value, editable, enabled: true, clicks: 0 });
const changed = (...names) => application.changed(...names);
const title = createDomTextControl({
  element: input, read: () => field("标题", input.value, true), changed,
  onInput(value, context) { model.title = value; context.changed("title", "draft_state"); },
});
function bindSave(element) {
  return createDomButtonControl({
    element, changed,
    read: () => ({ role: "button", title: element.textContent, value: savedTitle.textContent,
      clicks: Number(count.textContent), enabled: !element.disabled, editable: false }),
    onClick(context) {
      context.commit(() => {
        model.savedTitle = model.title;
        model.receipt = "confirmed";
        model.saves++;
        savedTitle.textContent = model.savedTitle;
        receipt.textContent = model.receipt;
        count.textContent = String(model.saves);
        context.changed("save", "receipt", "draft_state");
      });
    },
  });
}
let button = bindSave(byId("save"));
const application = createDynamicRegisteredApplication({
  title: title.control, save: button.control,
  receipt: { read: () => field("回执", receipt.textContent) },
  draft_state: { read: () => field("当前草稿", JSON.stringify(view())) },
});
const transport = await loadPageWasm(decisionDraftSemantics);
const host = createRegisteredAgentHost({ window: "draft-page", epoch: crypto.randomUUID(), transport,
  observations: { before: "objects_before", after: "objects_after" }, executionReports: "v1",
  application: { ...application, observe() {
    const current = view();
    if (current.title !== model.title || current.savedTitle !== model.savedTitle || current.receipt !== model.receipt
      || count.textContent !== String(model.saves)) throw new Error("draft_view_model_disagree");
    return application.observe();
  } } });
let release;
const outcome = byId("outcome");
const session = new AgentWorkflowSession({ host, provider: draftAgent("周报", async next => {
  if (new URLSearchParams(location.search).has("pause")) {
    const pause = Promise.withResolvers();
    release = (choice = next) => { release = undefined; pause.resolve(choice); };
    outcome.dataset.status = "choosing";
    return pause.promise;
  }
  return next;
}) });
byId("agent-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (session.busy) return;
  byId("submit").disabled = true;
  outcome.dataset.status = "running";
  try {
    const result = await session.submit(byId("message").value);
    byId("report").textContent = JSON.stringify({ status: result.status, error: result.error,
      step: result.selection?.step, effects: result.steps.flatMap(s => s.report ? [JSON.parse(s.report).effects] : []) });
    outcome.dataset.status = result.status;
  } finally { byId("submit").disabled = false; }
});

window.draftAcceptance = Object.freeze({
  model: () => ({ ...model }),
  declineWhileChoosing() { release(null); },
  replaceWhileChoosing() {
    if (!release) throw new Error("no_pending_choice");
    const previous = byId("save");
    const next = previous.cloneNode(true);
    previous.replaceWith(next);
    const replacement = bindSave(next);
    application.replace("save", replacement.control);
    button.dispose();
    button = replacement;
    release();
    return !previous.isConnected && next.isConnected;
  },
});
byId("message").value = "确保草稿以周报为标题保存";
outcome.dataset.status = "ready";
byId("submit").disabled = false;
window.addEventListener("pagehide", () => {
  session.cancel(); release?.(); host.close(); title.dispose(); button.dispose();
}, { once: true });
