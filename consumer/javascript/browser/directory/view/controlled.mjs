// Acceptance entry only. Pause either a Wasm request before dispatch or
// the editor's verification reply after it has checked the committed edit.
import { loadPageWasm } from "../../agent-form.mjs";
import { mount } from "./mount.mjs";

await mount(async semantics => {
  const transport = await loadPageWasm(semantics);
  const state = document.body.dataset;
  const stages = new Map([["gui.set_text", "before-edit"], ["gui.click", "before-save"]]);
  let held;
  return {
    ...transport,
    execute(run, signal) {
      return transport.execute({ ...run, onRequest(request) {
        if (held || !state.pause || state.pause !== stages.get(request.operation)) return run.onRequest(request);
        held = request;
        state.boundary = "held";
        signal.addEventListener("abort", () => { state.boundary = "cancelled"; }, { once: true });
        document.addEventListener("resume", () => run.onRequest(request), { once: true });
      } }, signal);
    },
    reply(reply) {
      if (held && reply.session === held.session && reply.request_id === held.request_id) state.boundary = reply.status;
      return transport.reply(reply);
    },
  };
}, host => ({
  ...host,
  async verifyDetailed(...args) {
    const result = await host.verifyDetailed(...args);
    if (document.body.dataset.pause === "before-reply" && result.verified) {
      document.body.dataset.boundary = "held";
      await new Promise(resolve => document.addEventListener("resume", resolve, { once: true }));
    }
    return result;
  },
}));
