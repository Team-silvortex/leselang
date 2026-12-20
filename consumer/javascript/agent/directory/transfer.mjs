// One example caller policy. The directory never selects peers, orders tasks,
// or interprets a service state. Only this caller depends on all three grants.
const route = [
  { host: "catalog", object: "selection", task: "inspect" },
  { host: "service", object: "status", task: "inspect" },
  { host: "editor", object: "title", task: "save_draft" },
];

export function prepareSave(agent, approvals, selected = new Map()) {
  const references = route.map(query => agent.resolve(selected.has(query.host)
    ? { ...query, instance: selected.get(query.host) } : query));
  const bindings = references.map((reference, index) => {
    const permit = approvals.get(reference.instance)?.permit;
    const task = route[index].task;
    return { reference, task, permit, signal: agent.approvalSignal(reference, task, permit) };
  });
  const controller = new AbortController();
  const lifetime = AbortSignal.any([controller.signal, ...bindings.map(b => b.signal)]);
  let spent = false;
  async function run() {
    if (spent) return { status: "rejected", error: "spent", possiblePartialEffects: false, steps: [] };
    spent = true;
    return agent.traceCalls(execute);
  }
  async function execute(invoke) {
    const steps = [];
    let possiblePartialEffects = false;
    const stop = () => ({ status: "cancelled", possiblePartialEffects, steps,
      error: controller.signal.aborted ? "caller_cancelled" : "dependency_retired" });
    for (const { reference, task, permit } of bindings) {
      if (lifetime.aborted) return stop();
      const args = task === "save_draft" ? { title: steps[0].result.value } : {};
      const result = await invoke(reference, task, args, permit, lifetime);
      steps.push({ reference, task, ...result });
      possiblePartialEffects ||= result.possiblePartialEffects || (task === "save_draft" && result.status === "verified");
      if (lifetime.aborted) return stop();
      if (result.status !== "verified") return { status: result.status, error: result.error, possiblePartialEffects, steps };
      if (reference.host === "service" && result.result.value !== "ready") {
        return { status: "failed", error: "service_not_ready", possiblePartialEffects, steps };
      }
    }
    return { status: "verified", possiblePartialEffects: false, steps };
  }
  return Object.freeze({ run, references: Object.freeze(references), cancel: () => controller.abort() });
}
