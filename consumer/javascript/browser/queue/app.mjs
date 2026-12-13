import { createRegisteredApplication } from "@leselang/bridge";
import { createDomButtonControl } from "@leselang/bridge/dom";
import { loadPageWasm, mountAgentForm } from "../agent-form.mjs";
import { queueSemantics } from "./catalog.mjs";
import { bindQueue } from "../workflow/ticket-handoff.mjs";

const button = document.getElementById("advance");
const counter = document.getElementById("served-count");
const display = document.getElementById("serving-ticket");
const scenario = document.documentElement.dataset.scenario ?? new URLSearchParams(location.search).get("scenario");
const displayStalled = scenario === "verification-failure";
const ticket = (number) => `A${String(number).padStart(3, "0")}`;

function callCount() {
  const number = Number(counter.textContent);
  if (!Number.isInteger(number) || number < 0 || number > 0xffff_ffff) throw new Error("叫号记录无效。");
  return number;
}

const advance = createDomButtonControl({
  element: button,
  changed: (...names) => application.changed(...names),
  read() {
    const calls = callCount();
    return { role: "button", title: button.textContent, enabled: !button.disabled,
      editable: false, clicks: calls, value: ticket(calls) };
  },
  onClick(context) {
    context.commit(() => {
      const count = callCount();
      if (count === 0xffff_ffff) throw new Error("叫号次数已达上限。");
      counter.textContent = String(count + 1);
      if (displayStalled) {
        context.changed("advance");
      } else {
        display.textContent = ticket(count + 1);
        context.changed("advance", "display");
      }
    });
  },
});
const application = createRegisteredApplication({
  advance: advance.control,
  display: { read() {
    return { role: "text_field", title: "当前号码", value: display.textContent, enabled: true, editable: false, clicks: 0 };
  } },
});

await mountAgentForm({
  window: "browser-queue",
  application,
  tabGrant: {
    page: "queue", task: "call_ticket",
    label: "允许本地工作流叫号、核对屏显，并将本次号码交给已授权的草稿页？",
    bind: (host, scope) => bindQueue(host, scope, () => ({ value: display.textContent, revision: String(callCount()) })),
  },
  transport: (_runtime, grantedTask) => loadPageWasm(queueSemantics, grantedTask),
  dispose: () => advance.dispose(),
});
