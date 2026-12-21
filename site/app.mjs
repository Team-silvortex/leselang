import wasm from "../target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm";
import { drawPulsar } from "./sky.mjs";

const get = id => document.getElementById(id);
const t = (en, zh) => document.documentElement.lang === "en" ? en : zh;
const copy = get("copy");
if (navigator.clipboard?.writeText) {
  copy.hidden = false;
  copy.onclick = async () => {
    const label = copy.querySelector("span");
    try {
      await navigator.clipboard.writeText(get("commands").textContent);
      label.textContent = t("Copied", "已复制");
    } catch {
      label.textContent = t("Select the commands to copy", "请选择命令并复制");
    }
  };
}

const scenarios = {
  grant: t("Allow one click. Check the reply and the saved status.", "授权点击一次，再检查回执和保存后的状态。"),
  read: t("Allow inspection only. The host will refuse the click.", "只允许观察，宿主会拒绝点击请求。"),
  lost: t("Allow one click, then make the handler fail after saving.", "授权点击一次，让处理函数在保存后抛出错误。"),
};
const summary = {
  ok: t("The click succeeded. A separate read confirmed the change.", "点击成功，独立读回也确认了这次更改。"),
  rejected: t("The host refused the click. The report is still pending.", "宿主拒绝了点击，报告仍为待核对。"),
  uncertain: t("The report changed, but the reply was lost. Lese did not retry.", "报告已变更，但回执丢失。Lese 没有重试。"),
};
const lab = get("lab");
const mode = () => document.querySelector("input[name=case]:checked").value;
const run = get("run");
const trace = get("trace");
let controller;
let runtime;

async function loadRuntime() {
  const [response, { runReview }] = await Promise.all([fetch(wasm), import("./demo.mjs")]);
  if (!response.ok) throw new Error("Wasm unavailable");
  return { module: await WebAssembly.compile(await response.arrayBuffer()), runReview };
}

function reset() {
  lab.dataset.state = "idle";
  run.disabled = get("scenarios").disabled = false;
  get("scenario").textContent = scenarios[mode()];
  trace.hidden = true;
  trace.open = false;
  get("phase").textContent = t("Ready", "就绪");
  get("status").textContent = t("Pending", "待核对");
  get("status").dataset.value = "pending";
  delete lab.dataset.receipt;
  get("summary").textContent = t("Run a scenario to compare the reply with the report.", "运行示例，比较动作回执和报告状态。");
  for (const key of ["receipt", "writes", "observed", "verified"]) get(key).textContent = "—";
}

function render(result) {
  const { receipt, observed, verified } = result;
  for (const key of ["receipt", "writes", "observed", "verified"]) get(key).textContent = String(result[key] ?? "—");
  get("status").textContent = observed === "done" ? t("Reviewed", "已核对")
    : observed === "pending" ? t("Pending", "待核对") : t("Unknown", "未知");
  get("status").dataset.value = observed;
  get("phase").textContent = verified ? t("Verified", "已验证") : t("Unverified", "未验证");
  get("summary").textContent = (verified || (receipt === "rejected" && observed === "pending")
    || (receipt === "uncertain" && observed === "done")) ? summary[receipt]
    : t("The evidence is incomplete. No retry was made.", "证据不足，未重试。");
  for (const key of ["action", "read"]) {
    const { source, exchanges } = result[key];
    get(key + "-source").textContent = source;
    get(key + "-events").replaceChildren(...exchanges.map(({ operation, status }) => {
      const row = document.createElement("li");
      row.textContent = operation + "  →  " + status;
      return row;
    }));
  }
  lab.dataset.receipt = receipt;
  trace.hidden = false;
  lab.dataset.state = "complete";
}

if (typeof globalThis.WebAssembly?.Suspending === "function" && typeof WebAssembly.promising === "function") {
  get("try-label").textContent = t("Run in browser", "在浏览器中运行");
  reset();
  get("fallback").hidden = true;
  lab.hidden = false;
  get("scenarios").onchange = reset;
  run.onclick = async () => {
    if (controller) return;
    reset();
    const signal = (controller = new AbortController()).signal;
    const selected = mode();
    run.disabled = get("scenarios").disabled = true;
    lab.dataset.state = "running";
    get("phase").textContent = t("Running", "执行中");
    get("summary").textContent = t("Checking this report…", "正在核对这份报告…");
    try {
      runtime ??= loadRuntime().catch(error => { runtime = null; throw error; });
      const { module, runReview } = await runtime;
      signal.throwIfAborted();
      const result = await runReview(module, selected, signal);
      if (!signal.aborted) render(result);
    } catch {
      if (signal.aborted) return;
      lab.dataset.state = "failed";
      get("phase").textContent = t("Unavailable", "执行失败");
      get("status").textContent = "—";
      get("summary").textContent = t("Could not confirm the result. Try the Node.js example below.", "无法确认结果。可以试试下方的 Node.js 示例。");
    } finally {
      if (!signal.aborted) {
        controller = null;
        run.disabled = get("scenarios").disabled = false;
      }
    }
  };
  window.addEventListener("pagehide", () => {
    controller?.abort();
    controller = null;
    reset();
  });
}

drawPulsar(document.querySelector(".sky canvas"));
