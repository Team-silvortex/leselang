import type { SessionLog } from "./log.js";
import { Bridge, guardBindings, type Reply, type Scope } from "../bridge.js";
import { compileSemanticCatalog } from "../semantics/index.js";
import { readReport, retainReport } from "../semantics/report.js";
import { fault, json, proposal } from "./data.js";
import { observations, samePlan, snapshots } from "./registered-evidence.js";
import { registeredSnapshotReader } from "./registered-application.js";
import type { AgentHost, WorkflowPlan } from "./session.js";
import { VERIFICATION_SUCCESS, rejectVerification, type VerificationResult } from "../verification.js";
import { consumePromiseRejection } from "../native-promise.js";

/** Application-owned synchronous registration, teardown and independent evidence. */
export interface RegisteredApplicationConnection {
  attach(bridge: Bridge): void;
  detach(bridge: Bridge): void;
  observe(): unknown;
  /** Optional structural identity; changes only when logical control bindings change. */
  bindingRevision?(): number;
}

export interface RegisteredAgentEndpoint {
  readonly window: string;
  readonly epoch: string;
}

export interface RegisteredAgentRun {
  readonly log?: SessionLog;
  readonly scope: Readonly<Scope>;
  /** Catalog task admitted by createRegisteredAgentHost. Required by the Wasm transport. */
  readonly task?: string;
  readonly source: string;
  readonly arguments: Readonly<Record<string, string>>;
  readonly inputMode?: "named_strings";
  readonly onRequest: (request: unknown) => void;
  /** Fence pending application mutations as soon as the carrier detects a terminal failure.
   * Process and stream cleanup may still be in progress. */
  readonly onInterrupted?: () => void;
}

/** Transport owns compilation, explicit VM driving and actual settlement. */
export interface RegisteredAgentTransport {
  describe(signal: AbortSignal): Promise<unknown>;
  execute(run: RegisteredAgentRun, signal: AbortSignal): Promise<unknown>;
  reply(reply: Reply): void | Promise<void>;
  cancel(scope: Readonly<Scope>): void | Promise<void>;
  close(endpoint: RegisteredAgentEndpoint): void | Promise<void>;
}

export interface RegisteredAgentHostOptions extends RegisteredAgentEndpoint {
  /** Opt into the bounded v1 execution-failure report contract for this host. */
  readonly executionReports?: "v1";
  readonly application: RegisteredApplicationConnection;
  readonly transport: RegisteredAgentTransport;
  /** Distinct top-level report field names, chosen by the trusted application. */
  readonly observations: { readonly before: string; readonly after: string };
  /** A synchronous throw refuses execution. An asynchronous preview may finish after the run. */
  readonly onSource?: (source: string) => void;
}

export interface RegisteredAgentHost extends AgentHost {
  captureWorkflowGuard: NonNullable<AgentHost["captureWorkflowGuard"]>;
  verifyDetailed: NonNullable<AgentHost["verifyDetailed"]>;
  /** Fence this endpoint immediately; outstanding transport work still settles. */
  close(): void;
}

export interface RegisteredExecutionResult {
  readonly scope: Readonly<Scope>;
  /** Original report text, or null when the transport returned no bounded text. */
  readonly report: string | null;
  readonly verification: VerificationResult;
}

/** The concrete host returned by createRegisteredAgentHost. */
export interface RegisteredExecutionHost extends RegisteredAgentHost {
  /** Execute once and independently verify this run before resolving. */
  executeVerified(plan: WorkflowPlan, signal: AbortSignal, log?: SessionLog): Promise<RegisteredExecutionResult>;
}

interface Slot { stop(): void }

function abortListener(stop: () => void) {
  let current: (() => void) | undefined = stop;
  return { notify: () => current?.(), retire: () => { current = undefined; } };
}

/** TypeScript permits Promise-returning callbacks in void positions. */
function synchronous<T>(result: T, code = "async_registered_application_callback"): T {
  if (result !== null && (typeof result === "object" || typeof result === "function") && "then" in result) {
    consumePromiseRejection(result);
    fault(code);
  }
  return result;
}

type CompiledCatalog = ReturnType<typeof compileSemanticCatalog>;

interface Completion {
  readonly prepared: ReturnType<CompiledCatalog["prepare"]>;
  readonly before: string;
  readonly report: string | null;
  readonly guiFailure?: "execution_failed" | "verification_interrupted";
  readonly bindingRevision?: number;
  readonly run: Slot;
  live(): boolean;
}

/**
 * An optional registered-object host above the existing AgentHost and Bridge.
 * One host exclusively owns a globally fresh window/epoch endpoint. Sessions
 * increase monotonically within it; replacing a host requires a fresh epoch.
 * No VM loop, scheduler, automatic retry or rollback is installed here.
 */
export function createRegisteredAgentHost(options: RegisteredAgentHostOptions): RegisteredExecutionHost {
  const selectedBindingRevision = options?.application?.bindingRevision;
  const executionReports = options?.executionReports;
  if (!options || typeof options !== "object"
    || !options.application || !options.transport
    || [options.application.attach, options.application.detach, options.application.observe,
      options.transport.describe, options.transport.execute, options.transport.reply,
      options.transport.cancel, options.transport.close].some((method) => typeof method !== "function")
    || (selectedBindingRevision !== undefined && typeof selectedBindingRevision !== "function")
    || (executionReports !== undefined && executionReports !== "v1")
    || (options.onSource !== undefined && typeof options.onSource !== "function")) {
    fault("invalid_registered_host_options");
  }
  let endpoint: RegisteredAgentEndpoint;
  try {
    const probe = new Bridge({ window: options.window, epoch: options.epoch, session: "validation" });
    endpoint = Object.freeze({ window: probe.scope.window, epoch: probe.scope.epoch });
    probe.close();
  } catch { fault("invalid_registered_endpoint"); }
  const fieldName = (value: unknown): value is string => typeof value === "string"
    && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value);
  const selected = options.observations;
  if (!selected || !fieldName(selected.before) || !fieldName(selected.after) || selected.before === selected.after) {
    fault("invalid_registered_observation_fields");
  }
  const observationFields = Object.freeze({ before: selected.before, after: selected.after });
  const { application, transport, onSource } = options;
  // Keep one application-owned method identity, even if the caller later rewrites its object.
  const bindingRevision = selectedBindingRevision?.bind(application);
  let active: Slot | null = null;
  let closed = false;
  let catalog: { raw?: string; prepared: CompiledCatalog } | null = null;
  let completed: Completion | null = null;
  let lastSession = 0;

  function readBindingRevision(): number | undefined {
    if (!bindingRevision) return undefined;
    let revision: unknown;
    try { revision = synchronous(bindingRevision()); }
    catch { fault("invalid_registered_binding_revision"); }
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
      fault("invalid_registered_binding_revision");
    }
    return revision;
  }
  function sameBindings(revision: number | undefined): boolean {
    if (!bindingRevision) return true;
    try { return readBindingRevision() === revision; }
    catch { return false; }
  }

  function check(signal: AbortSignal): void {
    if (closed) fault("registered_host_closed");
    if (signal.aborted) fault("registered_host_cancelled");
  }
  function available(signal: AbortSignal): void {
    if (!signal || typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function"
      || typeof signal.removeEventListener !== "function") fault("invalid_registered_signal");
    check(signal);
    if (active) fault("registered_host_busy");
  }
  function release(signal: AbortSignal, listener: ReturnType<typeof abortListener>, succeeded: boolean): void {
    // An external event target can retain its listener even when removal throws.
    listener.retire();
    try { signal.removeEventListener("abort", listener.notify); }
    catch (error) { if (succeeded) throw error; }
    finally { active = null; }
  }
  function quietly(callback: () => void | Promise<void>): void {
    try { void Promise.resolve(callback()).catch(() => {}); }
    catch { /* Local fences never depend on a transport acknowledgement. */ }
  }

  const observe = registeredSnapshotReader(application)
    ?? (() => snapshots(synchronous(application.observe(), "invalid_application_evidence")));

  // Sample between tasks under the same exclusivity fence as verification.
  // Readers are application callbacks and may close the endpoint or replace a
  // control while producing evidence. Pin the structural identity on both sides.
  function workflowSnapshot() {
    if (closed || active) fault("workflow_observation_stale");
    const current: Slot = { stop() {} };
    active = current;
    try {
      const revision = readBindingRevision();
      if (closed) fault("workflow_observation_stale");
      const state = observe();
      if (closed) fault("workflow_observation_stale");
      const unchanged = sameBindings(revision);
      if (!unchanged || closed) fault("workflow_observation_stale");
      return { revision, state };
    } finally { active = null; }
  }

  function verifyDetailed(report: unknown, plan: WorkflowPlan, signal: AbortSignal): VerificationResult {
    if (signal.aborted) fault("registered_host_cancelled");
    if (closed) return rejectVerification("verification_interrupted");
    if (active) return rejectVerification("completion_unavailable");
    const evidence = completed;
    completed = null;
    if (!evidence) return rejectVerification("completion_unavailable");
    return verifyCompletion(evidence, report, plan, signal);
  }

  function verifyCompletion(evidence: Completion, report: unknown, plan: WorkflowPlan, signal: AbortSignal): VerificationResult {
    if (!evidence.live()) return rejectVerification("verification_interrupted");
    const current: Slot = { stop() {} };
    active = current;
    const live = () => !closed && !signal.aborted && evidence.live() && active === current;
    try {
      try {
        if (plan !== evidence.prepared.plan && !samePlan(proposal(plan), evidence.prepared.plan)) return rejectVerification("plan_mismatch");
      } catch { return rejectVerification("plan_mismatch"); }
      // Bind every explanation to this attempt before exposing semantic detail.
      // Non-string/oversized transport results are never retained as evidence.
      if (typeof report !== "string" || evidence.report === null) return rejectVerification("invalid_report");
      if (report !== evidence.report) return rejectVerification("report_mismatch");
      if (!live()) return rejectVerification("verification_interrupted");
      const initialBindings = sameBindings(evidence.bindingRevision);
      if (!live()) return rejectVerification("verification_interrupted");
      if (!initialBindings) return rejectVerification("application_bindings_changed");
      // Both checks use the same exact integers and bounded, owned fields.
      // The decoded tree lives only for this single-use verification.
      const decoded = readReport(report);
      if (decoded === null) return rejectVerification("invalid_report");
      const verification = evidence.prepared.checkReport(decoded);
      if (!verification.verified) return verification;
      if (evidence.guiFailure) return rejectVerification(evidence.guiFailure);
      const observed = observations(decoded, observationFields);
      const after = observe();
      if (!live()) return rejectVerification("verification_interrupted");
      const finalBindings = sameBindings(evidence.bindingRevision);
      if (!live()) return rejectVerification("verification_interrupted");
      if (!finalBindings) return rejectVerification("application_bindings_changed");
      if (observed.before !== evidence.before) return rejectVerification("before_observation_mismatch");
      if (observed.after !== after) return rejectVerification("after_observation_mismatch");
      return VERIFICATION_SUCCESS;
    } catch {
      if (!live()) return rejectVerification("verification_interrupted");
      const unchanged = sameBindings(evidence.bindingRevision);
      if (!live()) return rejectVerification("verification_interrupted");
      return rejectVerification(unchanged ? "observation_invalid" : "application_bindings_changed");
    } finally { if (active === current) active = null; }
  }

  async function executePlan<T>(plan: WorkflowPlan, signal: AbortSignal, log: SessionLog | undefined,
    finish: (scope: Readonly<Scope>, report: unknown, evidence: Completion) => T): Promise<T> {
    available(signal);
    if (!catalog) fault("registered_catalog_unavailable");
    if (lastSession === 0xffff_ffff) fault("registered_session_exhausted");
    const selectedCatalog = catalog.prepared;
    const bridge = new Bridge({ ...endpoint, session: `run_${++lastSession}` });
    const scope = bridge.scope;
    const controller = new AbortController();
    let stopped = false;
    let started = false;
    let attaching = false;
    let attachmentStarted = false;
    let detached = false;
    let cleanupFailed = false;
    let cleanupError: unknown;
    let initialBindingRevision: number | undefined;
    let bindingsCaptured = false;
    let bindingsChanged = false;
    let pendingReplies = 0;
    let replyFailed = false;
    let handlingRequest = false;
    const detach = () => {
      if (!attachmentStarted || attaching || detached) return;
      detached = true;
      try { synchronous(application.detach(bridge)); }
      catch (error) { cleanupFailed = true; cleanupError = error; }
    };
    const current: Slot = {
      stop() {
        if (stopped) return;
        stopped = true;
        if (completed?.run === current) completed = null;
        bridge.close();
        controller.abort();
        detach();
        // Even a late delivery failure belongs to this captured scope. A
        // transport may still need to retire its delivery state after execute.
        if (started) quietly(() => transport.cancel(scope));
      },
    };
    const live = () => !closed && !stopped && !signal.aborted && !controller.signal.aborted;
    const checkRun = () => {
      check(signal);
      if (bindingsChanged) fault("application_bindings_changed");
      if (!live() || active !== current || (!started && bridge.closed)) fault("registered_host_cancelled");
    };
    const checkBindings = () => {
      if (!bindingRevision || !bindingsCaptured) return;
      const unchanged = sameBindings(initialBindingRevision);
      // Revision readers are application callbacks and cannot override cancellation.
      checkRun();
      if (!unchanged) {
        bindingsChanged = true;
        current.stop();
        fault("application_bindings_changed");
      }
    };
    // Claim the slot and cancellation fence before any application callback,
    // including observe() and partially successful attach().
    active = current;
    completed = null;
    const listener = abortListener(current.stop);
    let report: unknown;
    let evidence: Completion | undefined;
    try {
      signal.addEventListener("abort", listener.notify, { once: true });
      checkRun();
      initialBindingRevision = readBindingRevision();
      bindingsCaptured = true;
      checkRun();
      const ownedPlan = proposal(plan);
      checkRun();
      if (!ownedPlan.task) fault("registered_plan_task_required");
      const prepared = selectedCatalog.prepare(ownedPlan.task, ownedPlan.arguments);
      if (!samePlan(prepared.plan, ownedPlan)) fault("registered_plan_mismatch");
      checkRun();
      const before = observe();
      checkRun();
      checkBindings();
      attachmentStarted = true;
      attaching = true;
      try { synchronous(application.attach(bridge)); } finally { attaching = false; }
      checkRun();
      checkBindings();
      if (bindingRevision) guardBindings(bridge, checkBindings);
      if (onSource) consumePromiseRejection(onSource(prepared.plan.source));
      checkRun();
      checkBindings();
      const run: RegisteredAgentRun = Object.freeze({
        scope, ...(log ? { log } : {}), task: ownedPlan.task, source: prepared.plan.source, arguments: prepared.plan.arguments,
        ...(prepared.plan.inputMode ? { inputMode: prepared.plan.inputMode } : {}),
        onInterrupted: current.stop,
        onRequest(request: unknown) {
          // This closure always retains its own bridge and stop function.
          // Late requests receive rejection without affecting a later run.
          if (handlingRequest) {
            replyFailed = true;
            bridge.close();
          }
          handlingRequest = true;
          if (bindingRevision && !bridge.closed && live() && active === current) {
            try { checkBindings(); } catch { current.stop(); }
          }
          pendingReplies++;
          void bridge.handle(request).then((reply) => {
            if (reply.status !== "ok") {
              replyFailed = true;
              // Keep the reply channel open for the worker's terminal diagnostic.
              bridge.close();
            }
            if (bindingRevision && live() && active === current) checkBindings();
            // The carrier may synchronously present its next request from reply().
            handlingRequest = false;
            // Stop at the throw or first rejection callback. Propagating to the
            // outer catch would let a queued action run after delivery failed.
            try {
              const delivery = transport.reply(reply);
              if (delivery !== undefined) return Promise.resolve(delivery).then(() => { pendingReplies--; }, current.stop);
              pendingReplies--;
            } catch { current.stop(); }
          }).catch(current.stop);
        },
      });
      started = true;
      try { report = await transport.execute(run, controller.signal); }
      catch (error) {
        if (bindingsChanged && !signal.aborted && !closed) fault("application_bindings_changed");
        throw error;
      }
      if (bindingsChanged) { check(signal); fault("application_bindings_changed"); }
      const raw = retainReport(report);
      // Sample the application's Bridge before normal teardown closes every run.
      const guiFailure = replyFailed || pendingReplies > 0 ? "execution_failed"
        : bridge.closed ? "verification_interrupted" : undefined;
      evidence = { prepared, before, report: raw, guiFailure,
        bindingRevision: initialBindingRevision, run: current, live };
    } finally {
      bridge.close();
      try {
        detach();
        // A failed detach invalidates a completed run. If execution already
        // threw, preserve that cause, including an uncertain write.
        if (cleanupFailed && evidence !== undefined) throw cleanupError;
      } finally {
        release(signal, listener, evidence !== undefined && !cleanupFailed);
      }
    }
    // The verified path must consume its own evidence before yielding to another caller.
    return finish(scope, report, evidence);
  }

  const host: RegisteredExecutionHost = {
    captureWorkflowGuard() {
      const initial = workflowSnapshot();
      let live = true;
      return () => {
        if (live) {
          try {
            const current = workflowSnapshot();
            live = live && current.revision === initial.revision && current.state === initial.state;
          } catch { live = false; }
        }
        return live;
      };
    },
    async describe(signal) {
      available(signal);
      const controller = new AbortController();
      const current: Slot = { stop: () => controller.abort() };
      active = current;
      const previous = catalog;
      catalog = null;
      completed = null;
      const listener = abortListener(current.stop);
      try {
        signal.addEventListener("abort", listener.notify, { once: true });
        check(signal);
        const described = json(await transport.describe(controller.signal), "catalog", 256 * 1024);
        check(signal);
        if (active !== current || controller.signal.aborted) fault("registered_host_cancelled");
        // Always ask the transport. Only unchanged immutable wire text can
        // reuse this host's admitted declarations and fixed report policy.
        const selected = previous && typeof described === "string" && previous.raw === described
          ? previous
          : { raw: typeof described === "string" ? described : undefined,
              prepared: compileSemanticCatalog(described, executionReports ? { executionReports } : undefined) };
        check(signal);
        if (active !== current || controller.signal.aborted) fault("registered_host_cancelled");
        catalog = selected;
        return described;
      } finally {
        try { release(signal, listener, catalog !== null); }
        catch (error) { catalog = null; throw error; }
      }
    },

    execute(plan, signal, log) {
      return executePlan(plan, signal, log, (_scope, report, evidence) => {
        if (evidence.live()) completed = evidence;
        return report;
      });
    },

    executeVerified(plan, signal, log) {
      return executePlan(plan, signal, log, (scope, report, evidence) => Object.freeze({
        scope, report: evidence.report,
        verification: verifyCompletion(evidence, report, evidence.prepared.plan, signal),
      }));
    },

    verify(report, plan, signal) {
      return verifyDetailed(report, plan, signal).verified;
    },
    verifyDetailed,

    close() {
      if (closed) return;
      closed = true;
      catalog = null;
      completed = null;
      active?.stop();
      quietly(() => transport.close(endpoint));
    },
  };
  if (executionReports) Object.defineProperty(host, "executionReports", { enumerable: true, value: executionReports });
  return host;
}
