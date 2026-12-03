import assert from "node:assert/strict";
import { createRegisteredAgentHost, createRegisteredApplication, prepareSemanticCatalog } from "@leselang/bridge";
import { draftTaskId } from "./catalog.mjs";

export async function checkDraftInterruption(transport, closeBeforeSave) {
  const endpoint = { window: "draft", epoch: "close_during_save" };
  const signal = new AbortController().signal;
  const title = "桥接测试";
  const model = { title: "original", savedTitle: "original", saves: 0 };
  const state = (role, value, { editable = false, clicks = 0 } = {}) =>
    ({ role, title: role, value, clicks, enabled: true, editable });
  const application = createRegisteredApplication({
    title: {
      read: () => state("text_field", model.title, { editable: true }),
      setText(text, context) { context.commit(() => { model.title = text; }); },
    },
    save: {
      read: () => state("button", model.savedTitle, { clicks: model.saves }),
      async click(context) {
        if (closeBeforeSave) transport.close(endpoint);
        await Promise.resolve();
        context.commit(() => { model.savedTitle = model.title; model.saves++; });
        if (!closeBeforeSave) transport.close(endpoint);
      },
    },
    receipt: { read: () => state("text_field", "pending") },
  });
  const host = createRegisteredAgentHost({ ...endpoint, application, transport,
    observations: { before: "objects_before", after: "objects_after" } });
  try {
    const catalog = prepareSemanticCatalog(await host.describe(signal));
    const { plan } = catalog.prepare(draftTaskId, { title });
    await assert.rejects(host.execute(plan, signal), { name: "AbortError" });
    assert.deepEqual(model, { title, savedTitle: closeBeforeSave ? "original" : title, saves: closeBeforeSave ? 0 : 1 });
    assert.equal(host.verifyDetailed("{}", plan, signal).diagnostic.code, "completion_unavailable");
  } finally { host.close(); }
}
