import { createRegisteredApplication } from "@leselang/bridge";
import { openGui } from "../../../agent/directory/participant.mjs";
import { exposePage } from "../../workflow/page-link.mjs";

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
    document.getElementById(name).hidden = false;
    const draft = name === "editor" ? (await import("../../draft-config.mjs")).draft : undefined;
    const application = draft?.application ?? display(name === "catalog" ? "selection" : "status");
    const host = await openGui(name, application, makeTransport);
    const retire = exposePage(decorate(host), name, key, { runtimeLogs: true });
    if (draft) {
      // A manual edit ends remote access in this document. Keep its local
      // controls mounted so the user can still finish and save the draft.
      const manual = event => { if (event.isTrusted) retire("revoked"); };
      document.getElementById("draft-title").addEventListener("input", manual, true);
      document.getElementById("save").addEventListener("click", manual, true);
      window.addEventListener("pagehide", () => draft.dispose(), { once: true });
    }
  } catch (error) {
    document.getElementById("error").textContent = error.message;
  }
}
