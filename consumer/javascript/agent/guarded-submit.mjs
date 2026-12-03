import { createRegisteredApplication } from "@leselang/bridge";

export const readSubmitReasonSource = `
fn main() = bind(button: gui.find(name: "submit"), body:
  bind(state: gui.observe(target: button), body: field(value: state, name: "value")))
`;

// A true result acknowledges the click. The host's task ledger supplies the outcome.
export const guardedSubmitSource = `
fn main() = bind(button: gui.find(name: "submit"), body:
  bind(state: gui.observe(target: button), body:
    choose(when: and(left: field(value: state, name: "enabled"),
                     right: eq(left: field(value: state, name: "value"), right: "ready")),
           then: gui.click(target: button, expected_revision: field(value: state, name: "revision")),
           otherwise: false)))
`;

/** One application view for one submission. Human editing and confirmation are UI events. */
export function createGuardedSubmitApplication({ initialValue = "350 N", onSubmit, beforeCommit } = {}) {
  if (typeof onSubmit !== "function") throw new TypeError("a synchronous submission handler is required");
  let draft = initialValue, confirmed = initialValue;
  let editing = false, live = true, submissions = 0;

  function reason() {
    if (!live) return "stale_context";
    if (submissions) return "busy";
    return editing ? "draft_conflict" : "ready";
  }

  function submitConfirmed(changed) {
    const current = reason();
    if (current !== "ready") throw new Error(current);
    // Consume this confirmation before handing it off. A lost reply can follow a real write.
    submissions++;
    changed("submit");
    return onSubmit(confirmed);
  }

  const application = createRegisteredApplication({
    draft: { read: () => ({ role: "text_field", title: "Draft", value: draft,
      enabled: true, editable: false, clicks: 0 }) },
    submit: {
      read() {
        const current = reason();
        return { role: "button", title: "Submit confirmed value", value: current,
          enabled: current === "ready", editable: false, clicks: submissions };
      },
      async click(context) {
        if (beforeCommit) await beforeCommit();
        context.commit(() => submitConfirmed(context.changed));
      },
    },
  });
  return {
    ...application,
    edit(value) {
      // Starting a human edit invalidates earlier observations even if the text is identical.
      editing = true;
      draft = value;
      application.changed("draft", "submit");
    },
    confirm() {
      confirmed = draft;
      editing = false;
      application.changed("submit");
    },
    submitManually: () => submitConfirmed(application.changed),
    invalidateContext() { live = false; application.changed("submit"); },
    snapshot: () => ({ draft, confirmed, reason: reason(), submissions }),
  };
}
