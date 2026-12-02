import { AgentWorkflowSession, createRoutedWorkflowHost, prepareSemanticWorkflow } from "@leselang/bridge";
import { connectPage } from "./page-link.mjs";

const get = (id) => document.getElementById(id);
const run = get("run-workflow");
const status = get("workflow-outcome");
const report = get("workflow-report");
const stalled = new URLSearchParams(location.search).get("scenario") === "verification-failure";
if (stalled) {
  get("scenario-link").textContent = "恢复正常显示";
  get("scenario-link").href = location.pathname;
}

const endpoints = [];
let workflow;
let retired = false;

function show(phase, text) {
  status.dataset.status = phase;
  status.textContent = text;
}

async function openPage(name) {
  // Both templates are bundled with this document; only these known frames
  // receive a fresh, per-document handshake key.
  const frame = get(name + "-page");
  const key = crypto.randomUUID();
  const encoded = get(name + "-template").textContent.trim();
  const template = new TextDecoder("utf-8", { fatal: true }).decode(
    Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
  const scenario = name === "queue" && stalled ? ' data-scenario="verification-failure"' : "";
  const html = template
    .replace("<html ", () => `<html data-workflow-page="${name}" data-workflow-key="${key}"${scenario} `)
    .replace("<!--registered-wasm-->", () => get("lese-wasm-module").outerHTML);
  const ready = connectPage(frame, name, key);
  frame.srcdoc = html;
  const endpoint = await ready;
  if (retired) { endpoint.close(); throw new Error("页面连接已关闭。"); }
  endpoints.push(endpoint);
  return endpoint;
}

function retire() {
  retired = true;
  run.disabled = true;
  workflow?.cancel();
  for (const endpoint of endpoints) endpoint.close();
}
window.addEventListener("pagehide", retire, { once: true });
window.addEventListener("pageshow", (event) => {
  if (event.persisted && retired) show("closed", "页面连接已关闭。重新加载后可开始新工作流。");
});

try {
  if (typeof globalThis.WebAssembly?.Suspending !== "function" || typeof WebAssembly.promising !== "function") {
    throw new Error("此工作流需要支持 WebAssembly JSPI 的浏览器。");
  }
  const pages = await Promise.all([openPage("queue"), openPage("draft")]);
  workflow = new AgentWorkflowSession({
    host: createRoutedWorkflowHost(pages),
    provider: {
      async plan(context, signal) {
        signal.throwIfAborted();
        return prepareSemanticWorkflow(context.catalog, [
          { task: "call_ticket", arguments: {} },
          { task: "save_draft", arguments: { title: { fromStep: 0, format: "string" } } },
        ]);
      },
    },
  });
  run.disabled = false;
  show("idle", stalled ? "已模拟显示屏停滞" : "准备就绪");
} catch (error) {
  retire();
  show("failed", error.message);
}

run.addEventListener("click", async () => {
  if (!workflow || workflow.busy || retired) return;
  run.disabled = true;
  report.textContent = "";
  show("executing", "正在叫号并验证…");
  try {
    const result = await workflow.submit("叫号并保存");
    if (retired) return;
    report.textContent = JSON.stringify(result, null, 2);
    if (result.status === "verified") {
      show("verified", `已验证并保存 ${result.steps[1].plan.arguments.title}`);
    } else {
      const step = result.stoppedStep === 0 ? "叫号" : result.stoppedStep === 1 ? "保存" : "工作流";
      const reason = result.verificationFailure?.predicate ?? result.error ?? result.status;
      show(result.status, `${step}未完成 · ${reason}`);
    }
  } catch (error) {
    if (!retired) show("failed", error.message);
  } finally {
    run.disabled = retired;
  }
});
