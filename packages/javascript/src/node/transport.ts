import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { isPromise } from "node:util/types";
import { consumePromiseRejection } from "../native-promise.js";
import { pinCatalog } from "../agent/data.js";
import { registrySchemas } from "../operations/schema.js";
import type { Reply, Scope } from "../bridge.js";
import type { RegisteredAgentEndpoint, RegisteredAgentRun, RegisteredAgentTransport } from "../agent/registered-host.js";
import type { OperationSchema } from "../operations/index.js";
import type { OperationProfile } from "./operation-host.js";
import { WorkerProcess } from "./worker-process.js";
import { DEFAULT_WORKER_VERSION, FRAME_LIMIT, REQUEST_LIMIT, admitWorkerChallenge, checkWorkerRequestSize,
  decodeWorkerJson, exact, fitsDecodedText, validText, type WorkerVersion } from "./worker-protocol.js";
import { GuiWorkerClock, OperationWorkerClock, type NodeGuiWorkerProfile, type NodeOperationWorkerProfile } from "./worker-profile.js";
import { NodeOperationCompileError, NodeOperationCompileReasonError, readCompileDiagnostic,
  type CompileDiagnosticsVersion } from "./compile-diagnostic.js";

/** A trusted executable implementing the registered-agent worker protocol. */
export interface NodeAgentTransportOptions {
  /** Absolute path chosen by the host, never by an agent-generated plan. */
  readonly executable: string;
  /** Fixed arguments preceding --describe or --serve; no shell is invoked. */
  readonly args?: readonly string[];
  /** Add the application's declared semantics to the worker's base raw catalog. */
  readonly catalog: (baseCatalog: string) => string;
  /** Opt into worker protocol 3 execution failure reports; enable the host's matching report contract too. */
  readonly executionReports?: "v1";
  /** Whole-child deadline, including clean process closure: 20..60000 ms (default 15000). */
  readonly timeoutMs?: number;
  /** Display-only diagnostics; callback exceptions cannot authorize execution. */
  readonly onStderr?: (text: string) => void;
  /** Opt into the registered GUI benchmark handshake. Requires protocol 3 execution reports. */
  readonly onWorkerProfile?: (sample: NodeGuiWorkerProfile) => void;
}

type WorkerReply = Omit<Reply, "value"> & { readonly value: unknown };
interface ActiveWorker {
  readonly scope: Readonly<Scope> | undefined;
  fail(reason: unknown): void;
  reply(reply: WorkerReply): Promise<void>;
}
type CapturedRun = Pick<RegisteredAgentRun, "scope" | "source" | "onRequest" | "onInterrupted" | "log"> & { readonly version: WorkerVersion };

type OperationProfileSink = (sample: NodeOperationWorkerProfile) => void;

interface WorkerTransport extends RegisteredAgentTransport {
  discardIdle(): void;
  execute(run: RegisteredAgentRun, signal: AbortSignal, onOperationProfile?: OperationProfileSink): Promise<string>;
  reply(reply: WorkerReply): Promise<void>;
}

export type WorkerReuse = "sequential-v1" | "sequential-v2";

// Private to the paired benchmark. No subscriber runs inside the exchange.
// One row per admitted request, cleared at the start of the next call.
export const exchangeProbe = Symbol("exchangeProbe");
export type ExchangeProbe = ExchangeMarks[] & { report?: bigint[] };
interface ExchangeMarks {
  decode: bigint;
  decoded: bigint;
  dispatch: bigint;
  encode: bigint;
  encoded: bigint;
  write: bigint;
}

interface OperationMode {
  readonly profile: OperationProfile;
  readonly workerReuse?: WorkerReuse;
  readonly compileDiagnostics?: CompileDiagnosticsVersion;
  readonly operations: readonly OperationSchema[];
  grants(): readonly string[];
  retire(): void;
}

const START_LIMIT = 128 * 1024;
const REPORT_LIMIT = 128 * 1024;
const CATALOG_LIMIT = 256 * 1024;
const STDERR_LIMIT = 128 * 1024;
// The reference worker caps its structured observations at 96 KiB, plus terminal metadata.
const LOG_LIMIT = 98 * 1024;
const OUTPUT_LIMIT = 256 * REQUEST_LIMIT + FRAME_LIMIT;
// A non-empty append always allocates storage owned by the current task.
const EMPTY_FRAME = Buffer.alloc(0);
const replyFields = ["transport_version", "window", "epoch", "session", "request_id", "status", "value", "error"];
const sequentialReport = ["agent_worker_version", "kind", "scope", "report_json", "next_challenge"];
const compiledReport = [...sequentialReport, "compilation"];
const failure = (code: string): Error => new Error(code);
function encodeStart(frame: object): string {
  const line = JSON.stringify(frame) + "\n";
  if (!fitsDecodedText(line, START_LIMIT)) throw failure("node_worker_start_limit");
  return line;
}

function captureArguments(supplied: unknown, namedInputs: boolean): Readonly<Record<string, string>> {
  if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(supplied))) {
    throw failure("node_worker_invalid_arguments");
  }
  const keys = Reflect.ownKeys(supplied);
  if (keys.length > (namedInputs ? 8 : 1)) throw failure("node_worker_invalid_arguments");
  const arguments_: Record<string, string> = Object.create(null);
  let total = 0;
  for (const name of keys) {
    const field = Object.getOwnPropertyDescriptor(supplied, name);
    if (typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)
      || ["fn", "true", "false", "none", "body"].includes(name) || name.startsWith("_lese_")
      || !field?.enumerable || !("value" in field) || !validText(field.value, 4096) || field.value.includes("\0")) {
      throw failure("node_worker_invalid_arguments");
    }
    total += Buffer.byteLength(field.value);
    if (total > 16 * 1024) throw failure("node_worker_invalid_arguments");
    arguments_[name] = field.value;
  }
  return arguments_;
}

const label = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const sameEndpoint = (a: unknown, b: unknown, includeSession = false): boolean =>
  record(a) && record(b) && a.window === b.window && a.epoch === b.epoch && (!includeSession || a.session === b.session);
const sameScope = (a: unknown, b: unknown): boolean => sameEndpoint(a, b, true);

function notifyObserver<T>(observer: ((value: T) => void) | undefined, value: T): void {
  if (!observer) return;
  try { consumePromiseRejection(observer(value)); } catch { /* Diagnostics cannot change the worker outcome. */ }
}

/**
 * One fresh worker per task. Application state remains in the parent process.
 * A report never completes execute until the child has actually closed cleanly.
 */
export function createNodeAgentTransport(options: NodeAgentTransportOptions): RegisteredAgentTransport {
  return createWorkerTransport(options);
}

/** Internal construction shared by the two public hosts. Each pins its own request vocabulary. */
export function createWorkerTransport(options: Omit<NodeAgentTransportOptions, "catalog"> &
  Partial<Pick<NodeAgentTransportOptions, "catalog">> & { [exchangeProbe]?: ExchangeProbe },
  operationMode?: OperationMode): WorkerTransport {
  if (!options || typeof options !== "object" || !validText(options.executable, 4096) || !isAbsolute(options.executable) || options.executable.includes("\0")
    || (!operationMode && typeof options.catalog !== "function")
    || (options.args !== undefined && (!Array.isArray(options.args)
      || options.args.length > 16 || options.args.some((arg) => !validText(arg, 4096) || arg.includes("\0"))))
    || (options.onStderr !== undefined && typeof options.onStderr !== "function")) {
    throw failure("node_worker_invalid_options");
  }
  const executionReports = options.executionReports;
  if (executionReports !== undefined && executionReports !== "v1") throw failure("node_worker_invalid_options");
  const onProfile = operationMode ? undefined : options.onWorkerProfile;
  if (onProfile !== undefined && (typeof onProfile !== "function" || executionReports !== "v1")) {
    throw failure("node_worker_invalid_options");
  }
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 20 || timeoutMs > 60_000) throw failure("node_worker_invalid_timeout");
  const executable = options.executable, args = [...(options.args ?? [])];
  const reuseVersion = operationMode?.workerReuse === "sequential-v2" ? 2 : 1;
  const reuseArgs = operationMode?.workerReuse && [...args, `--serve-operations=v${reuseVersion}`];
  const catalog = options.catalog, onStderr = options.onStderr;
  let fixedDescription: object | undefined;
  const allowedNames = new Set(operationMode ? operationMode.operations.map((op) => op.name)
    : ["gui.list", "gui.find", "gui.observe", "gui.set_text", "gui.click"]);
  let active: ActiveWorker | null = null;
  let idle: WorkerProcess | undefined;
  function discardIdle(): void {
    idle?.discard();
    idle = undefined;
  }
  let closed = false;
  let endpoint: RegisteredAgentEndpoint | null = null;

  function available(signal: AbortSignal): void {
    if (closed) throw failure("node_worker_closed");
    if (!signal || typeof signal.aborted !== "boolean" || typeof signal.addEventListener !== "function") {
      throw failure("node_worker_invalid_signal");
    }
    if (signal.aborted) throw failure("node_worker_cancelled");
    if (active) throw failure("node_worker_busy");
  }

  function launch(mode: "--describe" | "--serve", signal: AbortSignal, run?: CapturedRun, start?: object,
    onOperationProfile?: OperationProfileSink): Promise<string> {
    available(signal);
    const version = run?.version ?? DEFAULT_WORKER_VERSION;
    const log = run?.log;
    // Logs and timing samples describe the entire lifetime of one child.
    const sequential = !!reuseArgs && !onOperationProfile && !log;
    const marks = sequential ? options[exchangeProbe] : undefined;
    if (marks) marks.length = 0;
    const first = start && !sequential ? encodeStart(start) : undefined;
    return new Promise<string>((resolve, reject) => {
      const profile = onProfile && mode === "--serve";
      if (!sequential) discardIdle();
      const resumed = idle?.resume() ? idle : undefined;
      idle = undefined;
      const launchArgs = sequential ? reuseArgs : [...args];
      if (!sequential) {
        if (profile) launchArgs.push("--profile-gui");
        if (onOperationProfile) launchArgs.push("--profile-operations=v1");
        if (log) launchArgs.push("--log-session", log.sessionId, "--log-level", log.minLevel);
        launchArgs.push(mode);
      }
      const guiClock = profile ? new GuiWorkerClock() : undefined;
      const operationClock = onOperationProfile ? new OperationWorkerClock() : undefined;
      const clock = guiClock ?? operationClock;
      const child = resumed?.child ?? spawn(executable, launchArgs, { shell: false });
      clock?.spawnReturned();
      const connection = resumed ?? new WorkerProcess(child);
      const { challenges } = connection;
      let error: Error | null = null;
      let terminalFailure: Error | undefined;
      let forceKill: ReturnType<typeof setTimeout> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let terminal = false, report: string | undefined;
      let pending: { readonly challenge: string; readonly serial: number } | null = null;
      let awaitingReady = sequential && !connection.nextChallenge;
      let operationRefused = false;
      let stdoutBytes = 0, stderrBytes = 0, lastSerial = 0;
      let buffer = EMPTY_FRAME, buffered = 0;
      // Only descriptions and split frames need storage beyond the current pipe chunk.
      function append(part: Buffer): void {
        const length = buffered + part.length;
        if (length > buffer.length) {
          const capacity = Math.max(length, Math.min(FRAME_LIMIT, buffer.length * 2));
          const grown = Buffer.allocUnsafe(capacity);
          buffer.copy(grown, 0, 0, buffered);
          buffer = grown;
        }
        part.copy(buffer, buffered);
        buffered = length;
      }
      let stderrDecoder: TextDecoder | undefined;
      const current: ActiveWorker = {
        scope: run?.scope,
        fail(reason) {
          if (error || active !== current) return;
          operationClock?.stop();
          error = reason instanceof Error ? reason : failure("node_worker_failed");
          pending = null;
          operationMode?.retire();
          notifyObserver(run?.onInterrupted, undefined);
          child.stdin.destroy();
          try { child.kill("SIGTERM"); } catch { /* The close event owns settlement. */ }
          forceKill = setTimeout(() => {
            try { child.kill("SIGKILL"); } catch {}
            // A descendant may retain the worker's pipe handles after its exit.
            // Drain diagnostics during the kill grace period, then detach our ends.
            child.stdout.destroy();
            child.stderr.destroy();
          }, 100);
        },
        reply(reply) {
          if (error || !pending) throw failure("node_worker_unexpected_reply");
          exact(reply, replyFields);
          if (!sameScope(reply, current.scope) || reply.transport_version !== 1 || reply.request_id !== pending.serial) {
            throw failure("node_worker_foreign_reply");
          }
          operationClock?.reply();
          const timing = marks?.[pending.serial - 1];
          if (timing) timing.encode = process.hrtime.bigint();
          const line = JSON.stringify({ agent_worker_version: version, kind: "reply",
            challenge: pending.challenge, reply }) + "\n";
          if (timing) timing.encoded = process.hrtime.bigint();
          if (!fitsDecodedText(line, REQUEST_LIMIT)) throw failure("node_worker_reply_limit");
          // Retire this delivery before callbacks or the next worker request.
          if (operationMode && reply.status !== "ok") operationRefused = true;
          pending = null;
          return new Promise<void>((yes, no) => {
            if (timing) timing.write = process.hrtime.bigint();
            child.stdin.write(line, "utf8", (writeError) => {
              if (writeError) { current.fail(failure("node_worker_write_failed")); no(writeError); }
              else yes();
            });
          });
        },
      };
      active = current;
      const abort = () => {
        if (!error) guiClock?.cancel();
        current.fail(failure("node_worker_cancelled"));
      };
      const sendStart = () => {
        if (error || !start) return;
        try {
          const line = first ?? encodeStart({ ...start, start_challenge: connection.nextChallenge });
          child.stdin.write(line, "utf8", (writeError) => {
            if (writeError) current.fail(failure("node_worker_write_failed"));
          });
        } catch (caught) { current.fail(caught); }
      };
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => current.fail(failure("node_worker_deadline")), timeoutMs);
      const frame = (bytes: Uint8Array): void => {
        if (terminal) throw failure("node_worker_after_terminal");
        const decode = marks ? process.hrtime.bigint() : 0n;
        const message = decodeWorkerJson(bytes, version, !!operationClock);
        const decoded = marks ? process.hrtime.bigint() : 0n;
        if (!record(message) || message.agent_worker_version !== version) throw failure("node_worker_invalid_version");
        if (awaitingReady) {
          exact(message, ["agent_worker_version", "kind", "reuse_version", "challenge"]);
          if (message.kind !== "operations_ready" || message.reuse_version !== reuseVersion) throw failure("node_worker_missing_ready");
          connection.nextChallenge = admitWorkerChallenge(message.challenge, challenges);
          awaitingReady = false;
          sendStart();
          return;
        }
        if (clock && message.kind === "profile_ready") {
          if (operationClock) {
            exact(message, ["agent_worker_version", "kind", "profile_version"]);
            if (message.profile_version !== 1) throw failure("node_worker_invalid_profile_version");
          } else exact(message, ["agent_worker_version", "kind"]);
          clock.ready();
          sendStart();
          return;
        }
        if (clock && clock.readyAt === undefined) throw failure("node_worker_missing_ready");
        if (message.kind === "request") {
          if (child.exitCode !== null || child.signalCode !== null) throw failure("node_worker_incomplete_result");
          exact(message, ["agent_worker_version", "kind", "challenge", "request"]);
          const request = message.request;
          checkWorkerRequestSize(version, bytes.length, request);
          if (pending) throw failure("node_worker_invalid_request");
          if (operationRefused) throw failure("operation_after_failure");
          exact(request, ["transport_version", "window", "epoch", "session", "request_id", "budget_ms", "operation", "arguments"]);
          if (!run || !sameScope(request, run.scope) || request.transport_version !== 1
            || typeof request.request_id !== "number" || request.request_id !== lastSerial + 1 || request.request_id > 256
            || typeof request.budget_ms !== "number" || !Number.isInteger(request.budget_ms) || request.budget_ms < 1 || request.budget_ms > 5000
            || typeof request.operation !== "string" || !allowedNames.has(request.operation)
            || !request.arguments || typeof request.arguments !== "object" || Array.isArray(request.arguments)) {
            throw failure("node_worker_foreign_request");
          }
          const challenge = admitWorkerChallenge(message.challenge, challenges);
          lastSerial = request.request_id;
          const delivery = { challenge, serial: lastSerial };
          pending = delivery;
          operationClock?.request();
          if (marks) marks.push({ decode, decoded, dispatch: process.hrtime.bigint(), encode: 0n, encoded: 0n, write: 0n });
          let dispatched: unknown;
          try { dispatched = run.onRequest(request); }
          catch (reason) {
            if (pending === delivery) throw reason;
            return;
          }
          if (dispatched !== undefined && isPromise(dispatched)) {
            // Only an explicit reply completes the exchange. A callback that
            // rejects after that reply no longer owns the pending request.
            void Promise.prototype.then.call(dispatched, undefined, (reason: unknown) => {
              if (active === current && pending === delivery) current.fail(reason);
            });
          }
        } else if (message.kind === "report") {
          if (sequential) {
            exact(message, reuseVersion === 2 ? compiledReport : sequentialReport);
            if (reuseVersion === 2 && message.compilation !== "compiled"
              && !(resumed && message.compilation === "reused")) throw failure("node_worker_invalid_frame");
            exact(message.scope, ["window", "epoch", "session"]);
            if (!sameScope(message.scope, run?.scope)) throw failure("node_worker_foreign_report");
            connection.nextChallenge = admitWorkerChallenge(message.next_challenge, challenges);
          } else exact(message, (guiClock || (operationClock && Object.hasOwn(message, "worker_profile")))
            ? ["agent_worker_version", "kind", "report_json", "worker_profile"]
            : ["agent_worker_version", "kind", "report_json"]);
          // Decoding the frame already checked both literal UTF-8 and escaped surrogates.
          if (pending || !fitsDecodedText(message.report_json, REPORT_LIMIT) || !message.report_json) throw failure("node_worker_invalid_report");
          operationClock?.terminal(message.worker_profile, lastSerial, true);
          if (guiClock) {
            const fields = message.worker_profile;
            exact(fields, ["compile_ns", "vm_local_ns", "exchange_ns", "exchange_count"]);
            guiClock.report(fields, lastSerial);
          }
          terminal = true;
          report = message.report_json;
          marks?.report?.push(decode, decoded, process.hrtime.bigint());
        } else if (message.kind === "error") {
          const detailed = Object.hasOwn(message, "diagnostic") && operationMode?.compileDiagnostics;
          const keys = ["agent_worker_version", "kind", "error"];
          if (detailed) keys.push("diagnostic");
          if (operationClock && Object.hasOwn(message, "worker_profile")) keys.push("worker_profile");
          exact(message, keys);
          if (!validText(message.error, 1024) || !message.error) throw failure("node_worker_invalid_error");
          terminal = true;
          const failureMessage = `node_worker_failed: ${message.error}`;
          if (detailed) {
            if (lastSerial !== 0 || !run) throw failure("node_worker_invalid_diagnostic");
            const diagnostic = readCompileDiagnostic(message.diagnostic, run.source, detailed);
            terminalFailure = "operation" in diagnostic
              ? new NodeOperationCompileError(failureMessage, diagnostic)
              : new NodeOperationCompileReasonError(failureMessage, diagnostic);
          } else terminalFailure = failure(failureMessage);
          if (!operationClock) throw terminalFailure;
          operationClock.terminal(message.worker_profile, lastSerial, false);
          // Fence outstanding work now. Keep observing the stream and process
          // until both settle so a partial terminal cannot pass as a complete sample.
          pending = null;
          operationMode?.retire();
        } else throw failure("node_worker_unknown_frame");
      };
      function stdout(chunk: Buffer): void {
        if (error) return;
        try {
          stdoutBytes += chunk.length;
          if (stdoutBytes > (mode === "--describe" ? CATALOG_LIMIT : OUTPUT_LIMIT)) throw failure("node_worker_output_limit");
          if (mode === "--describe") { append(chunk); return; }
          let start = 0;
          while (start < chunk.length) {
            if (terminal) throw failure("node_worker_after_terminal");
            const lf = chunk.indexOf(10, start);
            const end = lf < 0 ? chunk.length : lf + 1;
            const part = start === 0 && end === chunk.length ? chunk : chunk.subarray(start, end);
            if (buffered + part.length > FRAME_LIMIT) throw failure("node_worker_frame_limit");
            if (lf < 0) { append(part); break; }
            if (buffered) {
              append(part);
              frame(buffer.subarray(0, buffered));
              buffered = 0;
            } else {
              frame(part);
            }
            start = end;
          }
          if (sequential && terminal && !error) {
            if (operationRefused) throw failure("operation_after_failure");
            if (signal.aborted || closed) throw failure("node_worker_cancelled");
            stderrDecoder?.decode();
            detach(marks?.report);
            if (connection.park()) idle = connection;
            marks?.report?.push(process.hrtime.bigint());
            resolve(report!);
          }
        } catch (caught) { current.fail(caught); }
      }
      let partialLogLine = "", skippingLogLine = false, logBytes = 0;
      function stderr(chunk: Buffer): void {
        if (error && !log && !onStderr) return;
        try {
          stderrBytes += chunk.length;
          if (stderrBytes > STDERR_LIMIT + (log ? LOG_LIMIT : 0)) throw failure("node_worker_stderr_limit");
          stderrDecoder ??= new TextDecoder("utf-8", { fatal: true });
          const text = stderrDecoder.decode(chunk, { stream: true });
          if (log) {
            let start = 0;
            while (start < text.length) {
              const end = text.indexOf("\n", start);
              const part = text.slice(start, end < 0 ? undefined : end);
              if (partialLogLine.length + part.length > 1024) { skippingLogLine = true; partialLogLine = ""; }
              if (!skippingLogLine) partialLogLine += part;
              if (end < 0) break;
              if (!skippingLogLine && log.acceptRuntimeLine(partialLogLine)) logBytes += Buffer.byteLength(partialLogLine) + 1;
              partialLogLine = "";
              skippingLogLine = false;
              start = end + 1;
            }
            if (stderrBytes - Math.min(LOG_LIMIT, logBytes) - Buffer.byteLength(partialLogLine) > STDERR_LIMIT) {
              throw failure("node_worker_stderr_limit");
            }
          }
          notifyObserver(onStderr, text);
        } catch (caught) { current.fail(caught); }
      }
      function detach(times?: bigint[]): void {
        clearTimeout(timer); clearTimeout(forceKill);
        signal.removeEventListener("abort", abort);
        if (active === current) active = null;
        times?.push(process.hrtime.bigint());
        operationMode?.retire();
        times?.push(process.hrtime.bigint());
      }
      function close(code: number | null, exitSignal: NodeJS.Signals | null): void {
        const closeAt = clock && process.hrtime.bigint();
        detach();
        let usableTerminal = false;
        try {
          if (error) {
            if (guiClock && closeAt !== undefined && guiClock.readyAt !== undefined && signal.aborted
              && error.message === "node_worker_cancelled") notifyObserver(onProfile, guiClock.finish(closeAt, lastSerial));
            throw error;
          }
          if (signal.aborted || closed) throw failure("node_worker_cancelled");
          stderrDecoder?.decode();
          if (stderrBytes - Math.min(LOG_LIMIT, logBytes) > STDERR_LIMIT) throw failure("node_worker_stderr_limit");
          if (terminalFailure) {
            usableTerminal = !exitSignal && code !== null && code > 0 && !buffered && child.stdout.readableEnded;
            throw terminalFailure;
          }
          if (exitSignal || code !== 0) throw failure("node_worker_exit_failed");
          if (mode === "--describe") {
            const description = buffer.subarray(0, buffered);
            decodeWorkerJson(description);
            resolve(new TextDecoder("utf-8", { fatal: true }).decode(description));
          } else {
            if (pending || buffered || !terminal || typeof report !== "string") throw failure("node_worker_incomplete_result");
            if (operationRefused) throw failure("operation_after_failure");
            if (guiClock && closeAt !== undefined) notifyObserver(onProfile, guiClock.finish(closeAt, lastSerial));
            usableTerminal = true;
            resolve(report);
          }
        } catch (caught) { reject(caught); }
        finally {
          if (operationClock && closeAt !== undefined) {
            notifyObserver(onOperationProfile, operationClock.summary(closeAt, lastSerial, usableTerminal));
          }
        }
      }
      connection.task = {
        stdout, stderr, close, fail: current.fail,
        end() {
          // No terminal frame can follow EOF, even if the process is still running.
          if (mode === "--serve" && !terminal) current.fail(failure("node_worker_incomplete_result"));
        },
        exit(code, exitSignal) {
          const expectedFailure = operationClock && terminalFailure && code !== null && code > 0;
          if (exitSignal || (code !== 0 && !expectedFailure)) current.fail(failure("node_worker_exit_failed"));
          else if (pending) current.fail(failure("node_worker_incomplete_result"));
        },
      };
      if (signal.aborted) abort();
      if (!clock && !awaitingReady) sendStart();
    });
  }

  return {
    discardIdle,
    async describe(signal) {
      if (operationMode) {
        available(signal);
        if (fixedDescription) return fixedDescription;
        const { profile, operations } = operationMode;
        const description = Object.freeze({ schema_version: 1, profile, operations });
        if (registrySchemas.has(operations)) fixedDescription = pinCatalog(description);
        return description;
      }
      const base = await launch("--describe", signal);
      if (closed || signal.aborted) throw failure("node_worker_cancelled");
      const described = catalog!(base);
      if (closed || signal.aborted) throw failure("node_worker_cancelled");
      if (!validText(described, CATALOG_LIMIT)) throw failure("node_worker_invalid_catalog");
      return described;
    },
    async execute(run, signal, onOperationProfile) {
      available(signal);
      if (!run) throw failure("node_worker_invalid_scope");
      const selected = run.scope, onRequest = run.onRequest, onInterrupted = run.onInterrupted;
      const scope = Object.freeze({ window: selected?.window, epoch: selected?.epoch, session: selected?.session });
      if (typeof onRequest !== "function" || (onInterrupted !== undefined && typeof onInterrupted !== "function") || !label(scope.window)
        || !label(scope.epoch) || !label(scope.session)) throw failure("node_worker_invalid_scope");
      if (endpoint && !sameEndpoint(endpoint, scope)) throw failure("node_worker_foreign_endpoint");
      const source = run.source, inputMode = run.inputMode, supplied = run.arguments;
      if (!validText(source, 16 * 1024) || source.includes("\0")) throw failure("node_worker_invalid_source");
      if (inputMode !== undefined && inputMode !== "named_strings") throw failure("node_worker_invalid_input_mode");
      const namedInputs = inputMode === "named_strings";
      const version = operationMode ? 4 : executionReports === "v1" ? 3 : namedInputs ? 2 : 1;
      // Only the private operation host supplies a named proposal already
      // checked, detached and frozen by proposal(). Single inputs still need
      // the transport's NUL check. Public transport runs always take a copy.
      const arguments_ = operationMode && namedInputs ? supplied : captureArguments(supplied, namedInputs);
      const captured: CapturedRun = { scope, source, onRequest, onInterrupted, version, log: run.log };
      const start = { agent_worker_version: version, kind: "start",
        scope, source, arguments: arguments_,
        ...(version === 3 ? { input_mode: namedInputs ? "named_strings" : "single_string" } : {}),
        // Omit the historical default so existing v4 workers still admit this frame.
        ...(operationMode?.profile === "lese.operations" ? { profile: operationMode.profile } : {}),
        ...(operationMode?.compileDiagnostics ? { compile_diagnostics: operationMode.compileDiagnostics } : {}),
        ...(operationMode ? { operations: operationMode.operations, grants: operationMode.grants() } : {}) };
      endpoint ??= Object.freeze({ window: scope.window, epoch: scope.epoch });
      return launch("--serve", signal, captured, start, operationMode ? onOperationProfile : undefined);
    },
    reply(reply) {
      // A late old reply must not retire the currently running new child.
      if (!active?.scope || !sameScope(active.scope, reply)) return Promise.reject(failure("node_worker_foreign_reply"));
      const current = active;
      try { return current.reply(reply); }
      catch (error) { current.fail(error); return Promise.reject(error); }
    },
    cancel(scope) {
      if (active?.scope && sameScope(active.scope, scope)) active.fail(failure("node_worker_cancelled"));
    },
    close(selected) {
      if (endpoint && !sameEndpoint(endpoint, selected)) return;
      if (closed) return;
      closed = true;
      discardIdle();
      active?.fail(failure("node_worker_closed"));
    },
  };
}
