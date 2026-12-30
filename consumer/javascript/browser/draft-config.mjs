import { createRegisteredApplication } from "@leselang/bridge";
import { loadPageWasm } from "./agent-form.mjs";
import { createDomButtonControl, createDomTextControl } from "@leselang/bridge/dom";
import { draftSemantics, draftTaskId } from "./catalog.mjs";
import { createBrowserTransport } from "./transport.mjs";
import { bindDraft } from "./workflow/ticket-handoff.mjs";

const element = (id) => document.getElementById(id);
// Only manual DOM actions use this callback. Registered actions carry their
// own context, so a title assignment cannot invalidate its own save.
let edits = 0n, dirty = false, checkCommit;
function change(...names) {
  edits++;
  dirty = names.includes("title");
  application.changed(...names);
}
function guarded(context) {
  if (!checkCommit) return context;
  return { ...context, commit: write => context.commit(() => { checkCommit(); return write(); }) };
}
const query = new URLSearchParams(location.search);
const pendingReceipt = query.get("scenario") === "verification-failure";

const title = createDomTextControl({
  element: element("draft-title"),
  changed: change,
  read() {
    const input = element("draft-title");
    return { role: "text_field", title: "草稿标题", value: input.value,
      enabled: !input.disabled, editable: !input.readOnly, clicks: 0 };
  },
  validateText(value) {
    if (/[\r\n]/u.test(value)) throw new Error("草稿标题只接受单行文本。");
  },
  onInput(_text, context) { context.changed("title"); },
});

function saveCount() {
  const count = Number(element("save-count").textContent);
  if (!Number.isInteger(count) || count < 0 || count > 0xffff_ffff) throw new Error("无效的保存次数。");
  return count;
}

const save = createDomButtonControl({
  element: element("save"),
  changed: change,
  read() {
    return { role: "button", title: element("save").textContent, value: element("saved-title").textContent,
      enabled: !element("save").disabled, editable: false, clicks: saveCount() };
  },
  onClick(context) {
    context.commit(() => {
      const count = saveCount();
      if (count === 0xffff_ffff) throw new Error("保存次数已达上限。");
      element("saved-title").textContent = element("draft-title").value;
      element("save-count").textContent = String(count + 1);
      // The failure fixture commits the same save but leaves its acknowledgement outstanding.
      element("acknowledgement").textContent = pendingReceipt ? "pending" : "confirmed";
      context.changed("save", "receipt");
    });
  },
});

const receipt = {
  read() {
    return { role: "text_field", title: "保存回执", value: element("acknowledgement").textContent,
      enabled: true, editable: false, clicks: 0 };
  },
};
const application = createRegisteredApplication({
  title: { read: title.control.read, setText: (value, context) => title.control.setText(value, guarded(context)) },
  save: { read: save.control.read, click: context => save.control.click(guarded(context)) },
  receipt,
});

// Only the directory's local editor calls this after retiring its remote port.
// The new binding has no title setter. An uncertain prior save is read-only.
export function captureHandback() {
  const revision = edits, goal = title.control.read().value;
  const before = save.control.read(), ack = receipt.read().value;
  const write = before.clicks === 0 ? ack === "idle" && before.value === ""
    : ack === "confirmed" && before.value !== goal;
  let spent = false;
  const action = {
    read() {
      const current = save.control.read();
      // A new save exposes its own result, not the previous manual title
      // (which can exceed the task's byte limit). Guard the full copy below.
      return write && !spent ? { ...current, value: "" } : current;
    },
  };
  if (write) action.click = context => save.control.click({
    ...context, commit: mutation => context.commit(() => {
      const current = save.control.read();
      if (spent || edits !== revision || title.control.read().value !== goal || receipt.read().value !== ack
        || current.clicks !== before.clicks || current.value !== before.value) throw new Error("draft_changed");
      spent = true;
      return mutation();
    }),
  });
  function confirmed() {
    const now = save.control.read();
    return edits === revision && title.control.read().value === goal && now.value === goal
      && now.clicks > 0 && now.clicks === before.clicks + Number(write)
      && receipt.read().value === "confirmed";
  }
  return { goal, write, confirmed, application: createRegisteredApplication({
    title: { read: title.control.read }, save: action, receipt,
  }) };
}

export const draft = {
  window: "browser-draft", application, aliases: { 保存: draftTaskId },
  tabGrant: {
    page: "draft", task: draftTaskId,
    label: "允许本地工作流将叫号台核对过的号码填入草稿标题、保存并读取回执？手动编辑会中止本次交接。",
    bind(host, scope) {
      const draft = bindDraft(host, { ...scope, authorized: () => scope.authorized() && !dirty }, () => String(edits));
      checkCommit = draft.checkCommit;
      return draft;
    },
  },
  transport(runtime, grantedTask) {
    if (runtime === "wasm") return loadPageWasm(draftSemantics, grantedTask);
    if (runtime === "native") return createBrowserTransport();
    throw new Error("未知的执行环境。");
  },
  dispose() { save.dispose(); title.dispose(); },
};
