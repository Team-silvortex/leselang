import { createRegisteredApplication } from "@leselang/bridge";
import { openGui } from "../../../agent/directory/participant.mjs";
import { exposePage } from "../../workflow/page-link.mjs";
import { bindHandback } from "./handback.mjs";

const { workflowPage: name, workflowKey: key } = document.documentElement.dataset;
function display(id) {
  const element = document.getElementById(id);
  return createRegisteredApplication({ [id]: {
    read: () => ({ role: "text_field", title: id, value: element.textContent,
      enabled: true, editable: false, clicks: 0 }),
  } });
}

export async function mount(makeTransport, decorate = host => host) {
  try {
    const editor = name === "editor" ? await import("../../draft-config.mjs") : undefined;
    const application = editor?.draft.application ?? display(name === "catalog" ? "selection" : "status");
    const host = await openGui(name, application, makeTransport);
    const retire = exposePage(decorate(host), name, key, { runtimeLogs: true });
    if (editor) bindHandback(editor, retire, makeTransport, decorate);
    // Never expose an editable title while the first transport is still
    // opening and a user edit would not yet retire the remote grant.
    document.getElementById(name).hidden = false;
  } catch (error) {
    document.getElementById("error").textContent = error.message;
  }
}
