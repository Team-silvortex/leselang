import { AgentSession, createRegisteredAgentHost, createSemanticProvider } from "@leselang/bridge";

const element = (id) => document.getElementById(id);

// Standalone HTML owns the packaging. The public transport takes a compiled
// module and the application's declarations and has no dependency on the DOM.
export async function loadPageWasm(semantics, grantedTask) {
  if (grantedTask !== undefined) {
    const tasks = semantics.tasks.filter((declaration) => declaration.id === grantedTask);
    if (tasks.length !== 1) throw new Error("invalid_tab_task");
    // Pin the scope in the Wasm transport's own admitted catalog. A caller
    // cannot reach another task, even if it already knows the task's source.
    semantics = { ...semantics, tasks };
  }
  const embedded = element("lese-wasm-module");
  if (!embedded) throw new Error("离线页面缺少内嵌的 Wasm 模块。");
  const { createWasmTransport } = await import("@leselang/bridge/wasm");
  const binary = atob(embedded.textContent.trim());
  const module = await WebAssembly.compile(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  return createWasmTransport(module, { semantics });
}

export async function mountAgentForm({ window: windowName, application, transport: openTransport, aliases, dispose, tabGrant }) {
  const outcome = element("outcome");
  const runtime = document.documentElement.dataset.defaultRuntime ?? "native";
  document.documentElement.dataset.runtime = runtime;
  element("runtime").textContent = runtime === "wasm" ? "浏览器 Wasm" : "本机 Rust worker";

  let transport;
  let invitation;
  try {
    if (runtime === "wasm" && tabGrant && location.hash.startsWith("#lese-grant=")) {
      const { takeTabInvitation, mountTabGrant } = await import("./workflow/tab-grant.mjs");
      invitation = { key: takeTabInvitation(), mount: mountTabGrant };
    }
    transport = await openTransport(runtime, invitation ? tabGrant.task : undefined);
  } catch (error) {
    outcome.dataset.status = "failed";
    outcome.textContent = error?.message === "wasm_jspi_unavailable"
      ? "当前浏览器需要支持 WebAssembly JSPI 才能执行离线任务。"
      : error instanceof Error ? error.message : "执行环境加载失败。";
    return;
  }
  // Sandboxed srcdoc frames can have an opaque origin without randomUUID().
  const epoch = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
  const host = createRegisteredAgentHost({
    window: windowName, epoch, application,
    transport, executionReports: "v1",
    observations: { before: "objects_before", after: "objects_after" },
    onSource(source) { element("generated-source").textContent = source; },
  });

  if (invitation) {
    invitation.mount(host, { ...tabGrant, instance: epoch }, invitation.key);
    window.addEventListener("pagehide", dispose, { once: true });
    return;
  }

  const { workflowPage, workflowKey } = document.documentElement.dataset;
  if (workflowPage && window.parent !== window) {
    const { exposePage } = await import("./workflow/page-link.mjs");
    exposePage(host, workflowPage, workflowKey);
    element("agent-form").hidden = true;
    outcome.textContent = "已连接工作流";
    outcome.dataset.status = "idle";
    window.addEventListener("pagehide", dispose, { once: true });
    return;
  }

  const phases = {
    describing: "正在读取宿主目录…", planning: "正在生成 Lese 程序…",
    executing: "正在执行…", verifying: "正在验证页面读回结果…",
  };
  const session = new AgentSession({
    host, provider: createSemanticProvider({ aliases }),
    onEvent({ phase }) {
      if (phases[phase]) {
        outcome.dataset.status = phase;
        outcome.textContent = phases[phase];
      }
    },
  });
  const submit = element("submit");
  element("agent-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (session.busy || submit.disabled) return;
    submit.disabled = true;
    element("report").textContent = "";
    element("generated-source").textContent = "";
    delete outcome.dataset.predicate;
    delete outcome.dataset.partialEffects;
    try {
      const result = await session.submit(element("message").value);
      if (typeof result.report === "string") element("report").textContent = result.report;
      if (result.verificationFailure?.predicate) outcome.dataset.predicate = result.verificationFailure.predicate;
      outcome.textContent = result.status === "verified" ? "任务结果已验证。"
        : result.verificationFailure ? `验证失败 · ${result.verificationFailure.predicate ?? result.verificationFailure.code}`
        : result.error ?? result.status;
      outcome.dataset.status = result.status;
      outcome.dataset.partialEffects = String(result.possiblePartialEffects);
    } catch (error) {
      outcome.textContent = error instanceof Error ? error.message : "命令提交失败。";
      outcome.dataset.status = "failed";
      outcome.dataset.partialEffects = "false";
    } finally {
      submit.disabled = false;
    }
  });
  outcome.textContent = "等待任务";
  outcome.dataset.status = "idle";
  submit.disabled = false;
  window.addEventListener("pagehide", (event) => {
    session.cancel();
    if (!event.persisted) {
      host.close();
      dispose();
    }
  });
}
