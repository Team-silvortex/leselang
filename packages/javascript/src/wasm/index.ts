import { wasmLogLine } from "../agent/log.js";
import type { RegisteredAgentEndpoint, RegisteredAgentRun, RegisteredAgentTransport } from "../agent/registered-host.js";
import type { Request, Scope } from "../bridge.js";
import { consumePromiseRejection } from "../native-promise.js";
import { defineSemanticCatalog } from "../semantics/authoring.js";
import type { SemanticDescription } from "../semantics/declarations.js";
import { prepareSemanticCatalog } from "../semantics/index.js";

export interface WasmTransportOptions {
  /** Application task declarations, validated against the Rust module's operation catalog. */
  readonly semantics: SemanticDescription;
  /** Monotonic milliseconds. Defaults to performance.now(). */
  readonly now?: () => number;
}

export interface WasmTransport extends RegisteredAgentTransport {
  describe(signal: AbortSignal): Promise<string>;
  execute(run: RegisteredAgentRun, signal: AbortSignal): Promise<string>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const wireLimit = 32 * 1024;
const runBudgetMs = 15_000;

type Exchange = (request: number, length: number, reply: number, capacity: number) => Promise<number>;

// The pinned TypeScript DOM library predates JS Promise Integration.
interface Jspi {
  Suspending: new (exchange: Exchange) => WebAssembly.ImportValue;
  promising<T extends number[]>(run: (...args: T) => number): (...args: T) => Promise<number>;
}

interface RegisteredExports {
  memory: WebAssembly.Memory;
  lese_describe(): number;
  lese_input_ptr(): number;
  lese_output_ptr(): number;
  lese_run(length: number): number;
  lese_run_logged?(length: number, level: number): number;
  lese_log_ptr?(): number;
  lese_log_len?(): number;
}

function instantiate(module: WebAssembly.Module, imports: WebAssembly.ModuleImports): RegisteredExports {
  const { exports } = new WebAssembly.Instance(module, { lese: imports });
  if (!(exports.memory instanceof WebAssembly.Memory)
    || ["lese_describe", "lese_input_ptr", "lese_output_ptr", "lese_run"].some((name) => typeof exports[name] !== "function")) {
    throw new Error("wasm_invalid_registered_module");
  }
  return exports as unknown as RegisteredExports;
}

function output(exports: RegisteredExports, length: number, limit: number): string {
  if (!Number.isInteger(length) || !length || Math.abs(length) > limit) throw new Error("wasm_output_size");
  const bytes = new Uint8Array(exports.memory.buffer, exports.lese_output_ptr(), Math.abs(length));
  const text = decoder.decode(bytes);
  if (length < 0) throw new Error(text);
  return text;
}

const sameEndpoint = (a: RegisteredAgentEndpoint, b: RegisteredAgentEndpoint) =>
  a?.window === b.window && a?.epoch === b.epoch;
const sameScope = (a: Readonly<Scope>, b: Readonly<Scope>) => sameEndpoint(a, b) && a.session === b.session;

interface Pending {
  readonly id: number;
  readonly deadline: number;
  resolve(bytes: Uint8Array | null): void;
}

interface Run {
  readonly scope: Readonly<Scope>;
  readonly controller: AbortController;
  live(deadline?: number): boolean;
  pending: Pending | null;
}

/**
 * Own one registered GUI endpoint. Supply the compiled hosts/wasm module;
 * the caller owns loading and can share the module between independent pages.
 * Each admitted task gets a fresh VM instance and one outstanding host exchange.
 */
export function createWasmTransport(module: WebAssembly.Module, options: WasmTransportOptions): WasmTransport {
  const jspi = globalThis.WebAssembly as typeof WebAssembly & Jspi;
  if (typeof jspi?.Suspending !== "function" || typeof jspi.promising !== "function") {
    throw new Error("wasm_jspi_unavailable");
  }
  if (!options || (options.now !== undefined && typeof options.now !== "function")) {
    throw new Error("wasm_invalid_options");
  }
  const now = options.now ?? (() => performance.now());
  const discovery = instantiate(module, { is_live: () => 0, exchange: () => 0 });
  const rawCatalog = defineSemanticCatalog(output(discovery, discovery.lese_describe(), 256 * 1024), options.semantics);
  const catalog = prepareSemanticCatalog(rawCatalog, { executionReports: "v1" });
  let active: Run | null = null;
  let endpoint: RegisteredAgentEndpoint | null = null;
  let lastSession = 0;
  let closed = false;

  return {
    async describe(signal) {
      signal.throwIfAborted();
      if (closed) throw new Error("wasm_transport_closed");
      return rawCatalog;
    },
    async execute(run, signal) {
      signal.throwIfAborted();
      if (closed || active) throw new Error("wasm_transport_unavailable");
      const runDeadline = now() + runBudgetMs;
      const { task, source, arguments: args, inputMode, scope: selected, onRequest, onInterrupted } = run;
      if (typeof task !== "string") throw new Error("undeclared_plan");
      const plan = catalog.prepare(task, args).plan;
      if (plan.source !== source || plan.inputMode !== inputMode) throw new Error("undeclared_plan");
      const scope = Object.freeze({ window: selected?.window, epoch: selected?.epoch, session: selected?.session });
      const validLabel = (label: unknown) => typeof label === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(label);
      if (!validLabel(scope.window) || !validLabel(scope.epoch) || typeof onRequest !== "function"
        || (onInterrupted !== undefined && typeof onInterrupted !== "function")) {
        throw new Error("wasm_invalid_scope");
      }
      const match = typeof scope.session === "string" && /^run_([1-9][0-9]{0,9})$/.exec(scope.session);
      const number = match && Number(match[1]);
      if (!number || number > 0xffff_ffff || number <= lastSession || (endpoint && !sameEndpoint(scope, endpoint))) {
        throw new Error("wasm_foreign_or_reused_scope");
      }
      const start = encoder.encode(JSON.stringify({ agent_worker_version: 3, kind: "start", scope,
        source: plan.source, arguments: plan.arguments,
        input_mode: plan.inputMode === "named_strings" ? "named_strings" : "single_string" }));
      if (start.length >= 128 * 1024) throw new Error("wasm_start_size");

      signal.throwIfAborted();
      if (closed || active) throw new Error("wasm_transport_unavailable");
      const controller = new AbortController();
      const lifetime = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(runBudgetMs)]);
      function expire() { controller.abort(new DOMException("Wasm exchange timed out", "TimeoutError")); }
      function live(deadline = runDeadline) {
        if (!lifetime.aborted && now() >= deadline) expire();
        return !lifetime.aborted;
      }
      endpoint ??= scope;
      lastSession = number;
      const current: Run = { scope, controller, live, pending: null };
      // Closing the bridge must precede any queued application commit. The
      // host can also cancel this transport from inside the notification.
      let interruption = onInterrupted;
      function notifyInterruption() {
        const callback = interruption;
        interruption = undefined;
        try { consumePromiseRejection(callback?.()); }
        catch { /* Preserve the original transport failure. */ }
      }
      const settleAbort = () => {
        notifyInterruption();
        current.pending?.resolve(null);
      };
      lifetime.addEventListener("abort", settleAbort, { once: true });
      active = current;
      let exports: RegisteredExports;
      let serial = 0;
      let resumeDeadline = runDeadline;
      let dispatchFailure: { reason: unknown } | undefined;
      // No typed array into Wasm memory survives the suspended exchange.
      async function exchange(ptr: number, length: number, replyPtr: number, capacity: number): Promise<number> {
        if (!live() || current.pending || length <= 0 || length > wireLimit) return 0;
        const request: Request = JSON.parse(decoder.decode(new Uint8Array(exports.memory.buffer, ptr, length)));
        if (!sameScope(request, scope) || request.transport_version !== 1 || request.request_id !== ++serial || serial > 256) return 0;
        const start = now();
        request.budget_ms = Math.min(request.budget_ms, Math.floor(runDeadline - start));
        if (request.budget_ms < 1) { expire(); return 0; }
        const deadline = start + request.budget_ms;
        let failDispatch!: (reason: unknown) => void;
        const promise = new Promise<Uint8Array | null>((resolve) => {
          const pending = { id: serial, deadline, resolve };
          current.pending = pending;
          failDispatch = (reason) => {
            if (current.pending !== pending || lifetime.aborted) return;
            current.pending = null;
            dispatchFailure = { reason };
            // Resume Rust with an interrupted exchange so it can record the terminal Effect.
            notifyInterruption();
            resolve(null);
          };
        });
        const timer = setTimeout(expire, request.budget_ms);
        try {
          // Only reply() supplies bytes. A returned promise may report a
          // dispatch failure, and can settle after this request is retired.
          try {
            const dispatched: unknown = onRequest(request);
            if (dispatched !== undefined) void Promise.resolve(dispatched).catch(failDispatch);
          } catch (error) { failDispatch(error); }
          const bytes = await promise;
          if (!live(deadline) || !bytes || bytes.length > capacity) return 0;
          new Uint8Array(exports.memory.buffer, replyPtr, bytes.length).set(bytes);
          // Check again at VM acceptance after the JSPI continuation resumes.
          resumeDeadline = deadline;
          return bytes.length;
        } finally {
          clearTimeout(timer);
          current.pending = null;
        }
      }
      try {
        exports = instantiate(module, {
          is_live() {
            const open = live(resumeDeadline);
            resumeDeadline = runDeadline;
            return Number(open);
          },
          exchange: new jspi.Suspending(exchange),
        });
        new Uint8Array(exports.memory.buffer, exports.lese_input_ptr(), start.length).set(start);
        let length: number;
        const log = run.log;
        if (log && typeof exports.lese_run_logged === "function" && typeof exports.lese_log_ptr === "function"
          && typeof exports.lese_log_len === "function") {
          const level = { debug: 1, info: 2, warn: 3, error: 4 }[log.minLevel];
          try { length = await jspi.promising(exports.lese_run_logged)(start.length, level); }
          finally {
            // Read only this instance's bounded observation buffer, including on failure.
            try {
              const size = exports.lese_log_len();
              if (Number.isInteger(size) && size > 0 && size <= 98 * 1024) {
                const text = decoder.decode(new Uint8Array(exports.memory.buffer, exports.lese_log_ptr(), size));
                for (const line of text.split("\n")) wasmLogLine(log, line);
              }
            } catch { /* Incomplete observations cannot affect the execution result. */ }
          }
        } else length = await jspi.promising(exports.lese_run)(start.length);
        if (dispatchFailure) throw dispatchFailure.reason;
        if (!live()) lifetime.throwIfAborted();
        const report = output(exports, length, 128 * 1024);
        if (!live()) lifetime.throwIfAborted();
        return report;
      } catch (error) {
        notifyInterruption();
        throw error;
      } finally {
        lifetime.removeEventListener("abort", settleAbort);
        active = null;
      }
    },
    reply(reply) {
      const current = active;
      const pending = current?.pending;
      if (!current || !pending || !current.live(pending.deadline) || !sameScope(reply, current.scope)
        || reply.transport_version !== 1 || reply.request_id !== pending.id) {
        throw new Error("wasm_foreign_or_stale_reply");
      }
      const bytes = encoder.encode(JSON.stringify(reply));
      if (bytes.length > wireLimit) throw new Error("wasm_reply_size");
      if (current.pending !== pending || !current.live(pending.deadline)) throw new Error("wasm_foreign_or_stale_reply");
      current.pending = null;
      pending.resolve(bytes);
    },
    cancel(scope) {
      if (active && sameScope(scope, active.scope)) active.controller.abort();
    },
    close(selected) {
      if (endpoint && !sameEndpoint(selected, endpoint)) return;
      closed = true;
      active?.controller.abort();
    },
  };
}
