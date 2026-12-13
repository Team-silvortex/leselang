// The local operator grants one queue invocation at launch. The editor
// grants one transfer with a trusted click in this document.
import { createRegisteredAgentHost, prepareSemanticCatalog, readHandoff } from "@leselang/bridge";
import type { OperationTaskCatalog } from "@leselang/bridge/operations";
import { draft } from "../draft-config.mjs";
import { createPageProxy, servePagePort } from "../workflow/page-link.mjs";

const element = (id: string) => document.getElementById(id)!;
const { channel, instance, visit } = element("native-pair").dataset;
const outcome = element("outcome");
const form = element("agent-form");
const run = document.createElement("button"), revoke = document.createElement("button");
run.id = "run-workflow";
run.textContent = "允许叫号并保存一次";
revoke.id = "revoke";
revoke.textContent = "撤销草稿授权";
run.type = revoke.type = "button";
run.disabled = revoke.disabled = true;
form.previousElementSibling!.textContent = "原生叫号台";
form.replaceChildren("Rust 进程将叫下一号。草稿页会核对号码，再填写标题并保存。", run, revoke);
element("runtime").textContent = "Rust 进程 → TypeScript / Wasm";

const lifetime = new AbortController();
const { signal } = lifetime;
function show(status: string, text: string) {
  outcome.dataset.status = status;
  outcome.textContent = text;
}

type Replies = {
  pair: { catalog: OperationTaskCatalog };
  call_ticket: { handoff: unknown; effects: number };
  claim: { handoff: unknown };
  discard: {};
};
type Reply<T> = ({ ok: true } & T) | { ok: false; error: string };

async function request<K extends keyof Replies>(op: K, body: string): Promise<Reply<Replies[K]>> {
  const response = await fetch(channel + "/" + op, {
    method: "POST", headers: { "content-type": "text/plain" }, body,
    signal: op === "discard" ? AbortSignal.timeout(2000) : AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    redirect: "error", credentials: "omit", keepalive: op === "discard",
  });
  if (!response.ok) throw new Error("handoff_unconfirmed");
  return response.json();
}

function confirmed<T>(reply: Reply<T>): T {
  if (reply.ok !== true) throw new Error(reply.error ?? "handoff_unconfirmed");
  return reply;
}

async function mount() {
  const epoch = crypto.randomUUID();
  const host = createRegisteredAgentHost({
    window: draft.window, epoch, application: draft.application,
    transport: await draft.transport("wasm", draft.tabGrant.task),
    observations: { before: "objects_before", after: "objects_after" }, executionReports: "v1",
    onSource(source) { element("generated-source").textContent = source; },
  });
  let granted = false;
  const authorized = () => granted && !signal.aborted;
  const ports = new MessageChannel();
  const bound = draft.tabGrant.bind(host, { instance: epoch, visit: crypto.randomUUID(), authorized });
  const retire = servePagePort(bound, ports.port1);
  const editor = createPageProxy(ports.port2, authorized);
  function stop() {
    granted = false;
    lifetime.abort();
    retire("revoked");
    editor.close();
  }
  window.addEventListener("pagehide", () => { stop(); draft.dispose(); }, { once: true });
  revoke.addEventListener("click", event => { if (event.isTrusted && granted) stop(); });

  async function transfer() {
    const { port1, port2 } = new MessageChannel();
    let id: string | undefined, submitted = false, claimSettled = false, claimError: Error | undefined;
    try {
      const catalog = prepareSemanticCatalog(await editor.describe(signal), { executionReports: "v1" });
      const offer = await editor.reserveHandoff(visit, port1, signal);
      id = offer.id;
      const { catalog: source } = confirmed(await request("pair", JSON.stringify(offer.target)));
      const task = source.tasks.find(t => t.id === "call_ticket");
      if (source.profile !== "lese.tasks" || source.schema_version !== 1 || task?.result !== "string"
        || Object.keys(task.parameters).length !== 0 || !catalog.tasks.some(t => t.id === "save_draft")) {
        throw new Error("handoff_route");
      }
      signal.throwIfAborted();
      submitted = true;
      const call = confirmed(await request("call_ticket", offer.id));
      const handoff = readHandoff(call.handoff);
      if (handoff.id !== offer.id || handoff.source.instance !== instance || handoff.source.visit !== visit) {
        throw new Error("handoff_stale");
      }
      // Only the editor can ask for confirmation on this channel. The Rust
      // process issues a fresh answer from the live queue at claim time.
      port2.onmessage = async ({ data }) => {
        port2.onmessage = null;
        try {
          if (data !== offer.id) throw new Error("handoff_mismatch");
          const live = await request("claim", offer.id);
          // The source consumes the matching claim even when it reports stale evidence.
          claimSettled = true;
          port2.postMessage(JSON.stringify(readHandoff(confirmed(live).handoff)));
        } catch (cause) {
          claimError = cause as Error;
          port2.postMessage(null);
        }
      };
      const taskPlan = catalog.prepare("save_draft", { title: handoff.value });
      const { plan } = taskPlan;
      const raw = await editor.executeHandoff(plan, signal, JSON.stringify(handoff));
      const verification = await editor.verifyDetailed(raw, plan, signal);
      if (!verification.verified || !taskPlan.verify(raw)) throw new Error("draft_verification_failed");
      const report = JSON.parse(raw);
      if (report.result.value !== handoff.value) throw new Error("handoff_mismatch");
      signal.throwIfAborted();
      return { status: "verified", handoff, effects: [call.effects, report.effects] };
    } catch (cause) {
      const error = claimError ?? cause as Error;
      const cancelled = signal.aborted || error.message === "handoff_denied";
      return { status: cancelled ? "cancelled" : "failed", possiblePartialEffects: submitted, error: error.message };
    } finally {
      port1.close(); port2.close();
      if (id) editor.discardHandoff(id);
      if (submitted && !claimSettled && id) await request("discard", id).catch(() => {});
    }
  }

  run.addEventListener("click", async event => {
    if (!event.isTrusted || signal.aborted || run.disabled) return;
    granted = true;
    run.disabled = true;
    revoke.disabled = false;
    show("executing", "正在核对号码和草稿…");
    const result = await transfer();
    stop();
    revoke.disabled = true;
    element("report").textContent = JSON.stringify(result, null, 2);
    show(result.status, result.handoff ? "已核对并保存 " + result.handoff.value : "交接已停止，请核对两端记录。");
  });
  show("ready", "等待本页授权");
  run.disabled = false;
}
await mount().catch(error => show("failed", error.message));
