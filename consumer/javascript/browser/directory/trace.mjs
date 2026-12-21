// The demo owns this in-memory view. It never stores reports or permissions.
const limit = 256;
const get = id => document.getElementById(id);
const short = id => id?.slice(0, 8);
const status = {
  verified: "已验证", cancelled: "已停止", rejected: "已拒绝", failed: "失败", unconfirmed: "未确认",
  call_verified: "已验证", delivery_cancelled: "停止接收", call_rejected: "已拒绝", call_unconfirmed: "未确认",
  ended_without_reply: "未收到回执", late_reply_discarded: "已丢弃迟到回执",
};

function item(label, detail, state) {
  const li = document.createElement("li");
  const name = document.createElement("code"), text = document.createElement("span"), tag = document.createElement("b");
  li.dataset.state = state ?? "pending";
  name.textContent = label;
  text.textContent = detail;
  tag.textContent = status[state] ?? "进行中";
  li.append(name, text, tag);
  return li;
}

export function summarizeTrace(rows) {
  const calls = new Map(), finished = new Map();
  let effects = 0;
  for (const row of rows) {
    if (row.event === "call_requested") calls.set(row.call_id, { row, count: 0 });
    if (row.event === "workflow_finished") finished.set(row.call_id, row);
    const call = calls.get(row.call_id);
    if (!call) continue;
    if (row.grant_id) call.grant = row.grant_id;
    if (row.runtime?.event === "effect_accepted") { call.count++; effects++; }
    if (Object.hasOwn(status, row.event)) call.state = row.event;
  }
  return { calls, finished, effects };
}

export function mountTrace() {
  const rows = [];
  const details = get("trace").querySelector("details");
  let dropped = 0, queued = false;
  get("trace").hidden = false;
  get("trace-link").hidden = true;
  function raw() {
    get("trace-records").textContent = details.open ? JSON.stringify(rows, null, 2) : "";
  }
  function render() {
    queued = false;
    const { calls, finished, effects } = summarizeTrace(rows);
    const list = document.createDocumentFragment();
    for (const row of rows) {
      if (row.event === "approval_denied") {
        const label = row.task ? row.host + "." + row.task : "准备交接";
        const li = item(label, "实例 " + short(row.callee_instance) + " · 缺少有效授权，未发起调用", "rejected");
        li.dataset.refusal = row.callee_instance;
        list.append(li);
      } else if (row.event === "workflow_started") {
        const end = finished.get(row.call_id);
        const detail = "发起实例 " + short(row.caller_instance) + (end?.possible_partial_effects ? " · 请核对现场" : "");
        list.append(item("流程 " + short(row.trace_id), detail, end?.status));
      } else if (row.event === "call_requested") {
        const { count, grant, state } = calls.get(row.call_id);
        const label = row.task ? row.host + "." + row.task : "未定位";
        const detail = "实例 " + (short(row.callee_instance) ?? "—") + " · 授权 " + (short(grant) ?? "—")
          + " · " + count + " 个 Effect";
        const li = item(label, detail, state);
        li.dataset.call = row.call_id;
        list.append(li);
      }
    }
    get("trace-list").replaceChildren(list);
    get("trace-summary").textContent = calls.size + " 次调用 · " + effects + " 个 Effect 已接收 · "
      + rows.length + " 条事件" + (dropped ? " · 已省略 " + dropped + " 条事件" : "");
    raw();
  }
  details.addEventListener("toggle", raw);
  get("trace-clear").addEventListener("click", () => {
    rows.length = 0;
    dropped = 0;
    render();
  });
  render();
  return { minLevel: "debug", sink(row) {
    if (row.event === "trace_truncated") dropped += row.dropped;
    if (rows.length === limit) { rows.shift(); dropped++; }
    rows.push(row);
    if (!queued) { queued = true; queueMicrotask(render); }
  } };
}
