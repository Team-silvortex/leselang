import assert from "node:assert/strict";
import { withBrowserPage } from "./chrome-page.mjs";

const state = `({
  title: document.querySelector("#draft-title").value,
  savedTitle: document.querySelector("#saved-title").textContent,
  receipt: document.querySelector("#acknowledgement").textContent,
  saves: Number(document.querySelector("#save-count").textContent)
})`;

export async function runDraftDecisions(browser, url, context) {
  async function visit(location, exercise) {
    return withBrowserPage(browser, location, context, async ({ read, waitFor, click }) => {
      await waitFor('document.querySelector("#outcome")?.dataset.status === "ready"', "the decision fixture");
      // The independent observer survives control replacement and sees actual DOM events.
      await read(`window.writes = {input:0, click:0};
        document.addEventListener("input", e => { if (e.target.id === "draft-title") window.writes.input++ }, true);
        document.addEventListener("click", e => { if (e.target.id === "save") window.writes.click++ }, true);`);
      async function submit(whileChoosing) {
        await click("#submit");
        if (location.searchParams.has("pause")) {
          await waitFor('document.querySelector("#outcome").dataset.status === "choosing"', "the agent's live decision");
          if (whileChoosing) await whileChoosing();
          else assert.equal(await read("window.draftAcceptance.replaceWhileChoosing()"), true);
        }
        await waitFor('["failed","verified"].includes(document.querySelector("#outcome").dataset.status)', "a settled submission");
        return read('JSON.parse(document.querySelector("#report").textContent)');
      }
      return exercise({ read, submit });
    });
  }

  const normal = await visit(url, async ({ read, submit }) => {
    const first = await submit();
    assert.deepEqual(first, { status: "verified", step: 2, effects: [2, 10] });
    const persisted = { title: "周报", savedTitle: "周报", receipt: "confirmed", saves: 1 };
    assert.deepEqual(await read(state), persisted);
    assert.deepEqual(await read("window.draftAcceptance.model()"), persisted);
    assert.deepEqual(await read("window.writes"), { input: 1, click: 1 });

    const again = await submit();
    assert.deepEqual(again, { status: "verified", step: 1, effects: [2, 2] });
    assert.deepEqual(await read(state), persisted);
    assert.deepEqual(await read("window.draftAcceptance.model()"), persisted);
    assert.deepEqual(await read("window.writes"), { input: 1, click: 1 });

    await read('document.querySelector("#saved-title").textContent = "独立的页面变化"');
    const conflict = await submit();
    assert.deepEqual(conflict, { status: "failed", error: "draft_view_model_disagree", effects: [] });
    assert.deepEqual(await read(state), { ...persisted, savedTitle: "独立的页面变化" });
    assert.deepEqual(await read("window.draftAcceptance.model()"), persisted);
    assert.deepEqual(await read("window.writes"), { input: 1, click: 1 });
    return { first, again, conflict };
  });

  // Many applications disable an entire fieldset while leaving each control's
  // own disabled property false. Observe actual browser events and model writes.
  for (const id of ["draft-title", "save"]) {
    await visit(url, async ({ read, submit }) => {
      const before = await read(state);
      assert.equal(await read(`{
        const control = document.getElementById(${JSON.stringify(id)});
        const group = document.createElement("fieldset");
        group.disabled = true;
        control.before(group);
        group.append(control);
        !control.disabled && control.matches(":disabled");
      }`), true);
      assert.equal((await submit()).status, "failed");
      const expected = id === "save" ? { ...before, title: "周报" } : before;
      assert.deepEqual(await read(state), expected);
      assert.deepEqual(await read("window.draftAcceptance.model()"), expected);
      assert.deepEqual(await read("window.writes"), { input: id === "save" ? 1 : 0, click: 0 });

      // The first legend is the native exception to fieldset disabling.
      assert.equal(await read(`{
        const control = document.getElementById(${JSON.stringify(id)});
        const legend = document.createElement("legend");
        control.parentElement.prepend(legend);
        legend.append(control);
        !control.matches(":disabled");
      }`), true);
      assert.equal((await submit()).status, "verified");
      assert.equal((await read(state)).saves, 1);
      assert.deepEqual(await read("window.draftAcceptance.model()"), await read(state));
    });
  }

  const held = new URL(url);
  held.searchParams.set("pause", "1");
  const replaced = await visit(held, async ({ read, submit }) => {
    const before = await read(state);
    const stopped = await submit();
    assert.deepEqual(stopped, { status: "failed", error: "workflow_observation_changed", effects: [2] });
    assert.deepEqual(await read(state), before);
    assert.deepEqual(await read("window.draftAcceptance.model()"), before);
    assert.deepEqual(await read("window.writes"), { input: 0, click: 0 });
    return stopped;
  });
  const declined = await visit(held, async ({ read, submit }) => {
    const edited = { ...await read(state), title: "我的修改" };
    const stopped = await submit(() => read(`{
      const input = document.querySelector("#draft-title");
      input.value = "我的修改";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      window.draftAcceptance.declineWhileChoosing();
    }`));
    assert.deepEqual(await read(state), edited);
    assert.deepEqual(await read("window.draftAcceptance.model()"), edited);
    assert.deepEqual(await read("window.writes"), { input: 1, click: 0 });
    assert.deepEqual(stopped, { status: "failed", error: "workflow_decision_declined", effects: [2] });
    return stopped;
  });
  return { ...normal, replaced, declined };
}
