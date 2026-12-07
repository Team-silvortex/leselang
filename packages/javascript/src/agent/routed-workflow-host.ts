import { admitWorkflowGuard, type AgentHost, type AgentJson } from "./session.js";
import { boundedText, fault, json, proposal, sameJson } from "./data.js";
import { samePlan } from "./registered-evidence.js";
import { prepareSemanticCatalog, type PreparedSemanticTask } from "../semantics/index.js";
import { validate } from "../semantics/catalog.js";
import { decode, encode, equal, list, record, type RecordValue } from "../semantics/json.js";
import { rejectVerification, settleVerificationResult, VERIFICATION_SUCCESS, type VerificationResult } from "../verification.js";

const catalogLimit = 256 * 1024;
interface CatalogSnapshot {
  readonly raw: string;
  readonly fromText: boolean;
}

// Validate each catalog on its own before taking the union. A task on one
// endpoint cannot borrow another endpoint's declaration to pass admission.
function joinCatalogs(hosts: readonly AgentHost[], snapshots: CatalogSnapshot[], executionReports: AgentHost["executionReports"]) {
  const owners = new Map<string, AgentHost>();
  const operations = new Map<string, RecordValue>();
  const tasks: RecordValue[] = [];
  let base: RecordValue | undefined;
  let version: bigint | undefined;
  for (const [index, { raw }] of snapshots.entries()) {
    const local = record(decode(raw, catalogLimit));
    const checked = validate(local);
    const { semantics, ...native } = local;
    if (base === undefined) {
      base = native;
      version = checked.semanticVersion;
    } else if (!equal(base, native) || checked.semanticVersion !== version) {
      fault("incompatible_workflow_catalogs");
    }
    for (const entry of list(record(semantics).operations, 64)) {
      const claim = record(entry);
      const name = claim.operation as string;
      const prior = operations.get(name);
      if (!prior) operations.set(name, claim);
      else if (prior.effect !== claim.effect || prior.completion !== claim.completion) {
        fault("incompatible_workflow_operation");
      } else if (prior.summary !== claim.summary) {
        // Each page can describe its use of a shared operation differently.
        // Keep its neutral operation name in the common planning catalog.
        prior.summary = name;
      }
    }
    for (const [id, task] of checked.tasks) {
      if (owners.has(id)) fault("ambiguous_workflow_task");
      owners.set(id, hosts[index]!);
      tasks.push(task);
    }
  }
  const raw = encode({ ...base, semantics: { version: version!, operations: [...operations.values()], tasks } });
  const catalog = prepareSemanticCatalog(raw, { executionReports });
  return { raw, catalog, owners, snapshots };
}

/**
 * Route sequential workflow steps to fixed, trusted application hosts. All
 * hosts must describe the same native catalog, semantic version and report
 * mode. Task IDs are unique across the combined catalog. Each describe checks
 * every participant against its first snapshot; replace the router when the
 * application contracts change. Endpoint verification is one-shot per step.
 */
export function createRoutedWorkflowHost(participants: readonly AgentHost[]): AgentHost {
  if (!Array.isArray(participants) || participants.length < 2 || participants.length > 8) fault("invalid_workflow_hosts");
  const hosts: readonly AgentHost[] = [...participants];
  const executionReports = hosts[0]?.executionReports;
  if (new Set(hosts).size !== hosts.length || (executionReports !== undefined && executionReports !== "v1")
    || hosts.some((host) => !host || host.executionReports !== executionReports
      || [host.describe, host.execute, host.verify].some((method) => typeof method !== "function")
      || (host.captureWorkflowGuard !== undefined && typeof host.captureWorkflowGuard !== "function")
      || (host.verifyDetailed !== undefined && typeof host.verifyDetailed !== "function"))) fault("invalid_workflow_hosts");

  const guards = new Map(hosts.map(host => [host, host.captureWorkflowGuard?.bind(host)]));

  let pinned: ReturnType<typeof joinCatalogs> | undefined;
  let ready = false;
  let busy = false;
  let completion: { owner: AgentHost; prepared: PreparedSemanticTask; report: AgentJson; signal: AbortSignal } | undefined;

  async function exclusive<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (busy) fault("workflow_host_busy");
    busy = true;
    try { return await operation(); }
    finally { busy = false; }
  }

  const verifyDetailed: NonNullable<AgentHost["verifyDetailed"]> = (report, plan, signal) => exclusive(signal, async () => {
    const item = completion;
    completion = undefined;
    if (!item) return rejectVerification("completion_unavailable");
    if (item.signal.aborted) return rejectVerification("verification_interrupted");
    if (!samePlan(item.prepared.plan, proposal(plan))) return rejectVerification("plan_mismatch");
    if (!Object.is(report, item.report) && !sameJson(json(report, "report"), item.report)) {
      return rejectVerification("report_mismatch");
    }
    signal.throwIfAborted();
    // An independent readback can have a shorter lifetime than the execution,
    // and the original page can retire while that readback is still pending.
    const lifetime = item.signal === signal ? signal : AbortSignal.any([item.signal, signal]);
    let result: VerificationResult;
    try {
      result = item.owner.verifyDetailed
        ? await settleVerificationResult(item.owner.verifyDetailed(item.report, item.prepared.plan, lifetime))
        : await item.owner.verify(item.report, item.prepared.plan, lifetime) === true
          ? VERIFICATION_SUCCESS : rejectVerification("host_verification_missing");
    } catch (error) {
      signal.throwIfAborted();
      if (item.signal.aborted) return rejectVerification("verification_interrupted");
      throw error;
    }
    signal.throwIfAborted();
    if (item.signal.aborted) return rejectVerification("verification_interrupted");
    return result.verified ? item.prepared.verifyDetailed(item.report) : result;
  });

  return {
    ...(executionReports ? { executionReports } : {}),
    ...([...guards.values()].some(Boolean) ? {
      captureWorkflowGuard(tasks: readonly string[]) {
        if (busy || !pinned) fault("workflow_catalog_unavailable");
        if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 3) fault("invalid_workflow_task");
        busy = true;
        try {
          const groups = new Map<AgentHost, string[]>();
          for (const task of tasks) {
            const owner = pinned.owners.get(task);
            if (!owner) fault("invalid_workflow_task");
            const group = groups.get(owner);
            if (group) group.push(task);
            else groups.set(owner, [task]);
          }
          const captures = [...groups].map(([owner, names]) => {
            const capture = guards.get(owner);
            if (!capture) fault("workflow_decision_guard_required");
            return () => capture(Object.freeze(names));
          });
          const probes = captures.map(capture => admitWorkflowGuard(capture()));
          let live = true;
          return () => {
            if (busy || !live) { live = false; return false; }
            busy = true;
            try {
              if (!probes.every(probe => probe() === true)) live = false;
            }
            catch { live = false; }
            finally { busy = false; }
            return live;
          };
        } finally { busy = false; }
      },
    } : {}),
    describe(signal) {
      return exclusive(signal, async () => {
        ready = false;
        completion = undefined;
        const snapshots: CatalogSnapshot[] = [];
        for (const [index, host] of hosts.entries()) {
          signal.throwIfAborted();
          const value = await host.describe(signal);
          signal.throwIfAborted();
          // Keep raw catalogs byte-for-byte, including integer tokens and
          // metadata that does not appear in the merged planning catalog.
          const fromText = typeof value === "string";
          const raw = fromText ? boundedText(value, catalogLimit, "catalog", true)
            : encode(decode(value, catalogLimit));
          const previous = pinned?.snapshots[index];
          if (previous && (previous.raw !== raw || previous.fromText !== fromText)) fault("workflow_catalog_changed");
          snapshots.push({ raw, fromText });
        }
        pinned ??= joinCatalogs(hosts, snapshots, executionReports);
        signal.throwIfAborted();
        ready = true;
        return pinned.raw;
      });
    },
    execute(plan, signal, log) {
      return exclusive(signal, async () => {
        if (!ready || !pinned) fault("workflow_catalog_unavailable");
        ready = false;
        completion = undefined;
        const request = proposal(plan);
        if (!request.task) fault("invalid_workflow_task");
        const owner = pinned.owners.get(request.task);
        if (!owner) fault("invalid_workflow_task");
        const prepared = pinned.catalog.prepare(request.task, request.arguments);
        if (!samePlan(prepared.plan, request)) fault("invalid_workflow_plan");
        signal.throwIfAborted();
        const raw = log ? await owner.execute(prepared.plan, signal, log) : await owner.execute(prepared.plan, signal);
        signal.throwIfAborted();
        const report = json(raw, "report");
        signal.throwIfAborted();
        completion = { owner, prepared, report, signal };
        return report;
      });
    },
    verifyDetailed,
    async verify(report, plan, signal) { return (await verifyDetailed(report, plan, signal)).verified; },
  };
}
