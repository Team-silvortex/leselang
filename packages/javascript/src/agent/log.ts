import type { AgentState } from "./session.js";

export type LogLevel = "debug" | "info" | "warn" | "error";
const ranks = { debug: 1, info: 2, warn: 3, error: 4 } as const;
const runtimeLevels = {
  session_started: "info", session_completed: "info", session_failed: "error", session_cancelled: "warn",
  effect_requested: "debug", effect_authorized: "debug", effect_dispatched: "debug", effect_accepted: "debug",
  effect_rejected: "warn", log_truncated: "warn",
} as const;
const stages = ["poll", "authorize", "dispatch", "accept", "cancel", "output"] as const;
type Stage = typeof stages[number];

export interface SessionLogRecord {
  readonly schema_version: 1;
  readonly kind: "lese_log";
  readonly session_id: string;
  readonly level: LogLevel;
  readonly event: keyof typeof runtimeLevels | `agent_${AgentState["phase"]}`;
  readonly task_id?: number;
  readonly step_index?: number;
  readonly possible_partial_effects?: boolean;
  readonly effect_index?: number;
  readonly operation?: string;
  readonly fuel_remaining?: number;
  readonly stage?: Stage;
}

export interface SessionLogOptions {
  /** Host-owned correlation label, 1–64 ASCII letters, digits, dots, underscores or dashes. */
  readonly sessionId: string;
  readonly minLevel: LogLevel;
  readonly sink: (record: SessionLogRecord) => void;
}

const createdLog = Symbol("SessionLog");

/** An immutable, host-owned subscription. Scope and logging never grant execution authority. */
export interface SessionLog {
  readonly [createdLog]: true;
  readonly sessionId: string;
  readonly minLevel: LogLevel;
  /** Returns true for a recognized line, including a record filtered by level. */
  acceptRuntimeLine(line: string): boolean;
}

class LogSubscription implements SessionLog {
  readonly [createdLog] = true;
  readonly sessionId: string;
  readonly minLevel: LogLevel;
  readonly #sink: SessionLogOptions["sink"];
  readonly #taskId?: number;
  readonly #stepIndex?: number;

  constructor(options: SessionLogOptions, taskId?: number, stepIndex?: number) {
    const { sessionId, minLevel, sink } = options;
    if (typeof sessionId !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(sessionId)
      || typeof minLevel !== "string" || !Object.hasOwn(ranks, minLevel) || typeof sink !== "function") throw new Error("invalid_session_log");
    this.sessionId = sessionId;
    this.minLevel = minLevel;
    this.#sink = sink;
    this.#taskId = taskId;
    this.#stepIndex = stepIndex;
    Object.freeze(this);
  }

  /** @internal */
  forTask(taskId: number, stepIndex?: number): LogSubscription {
    return new LogSubscription({ sessionId: this.sessionId, minLevel: this.minLevel, sink: this.#sink }, taskId, stepIndex);
  }

  /** @internal */
  agent(state: AgentState & { readonly stepIndex?: number }): void {
    const level = state.phase === "failed" ? "error"
      : state.phase === "cancelled" || state.phase === "cancelling" ? "warn" : "info";
    if (ranks[level] < ranks[this.minLevel]) return;
    this.#write({ level, event: `agent_${state.phase}`, possible_partial_effects: state.possiblePartialEffects,
      ...(state.stepIndex === undefined ? {} : { step_index: state.stepIndex }) });
  }

  /** Accept one UTF-8-decoded native runtime record for this session. Unrelated diagnostics are ignored. */
  acceptRuntimeLine(line: string): boolean { return this.readRuntimeLine(line, this.sessionId); }

  /** @internal The fixed Wasm identifier is local to one freshly instantiated module. */
  readRuntimeLine(line: string, wireId: string): boolean {
    if (typeof line !== "string" || line.length > 1024) return false;
    let data;
    try { data = JSON.parse(line); } catch { return false; }
    if (!data || data.schema_version !== 1 || data.kind !== "lese_log" || data.session_id !== wireId
      || typeof data.event !== "string" || !Object.hasOwn(runtimeLevels, data.event)) return false;
    const event = data.event as keyof typeof runtimeLevels;
    const level = runtimeLevels[event];
    if (data.level !== level) return false;
    if (ranks[level] < ranks[this.minLevel]) return true;
    // Copy only typed native metadata. In particular, arbitrary child diagnostics,
    // source paths, provider messages, challenges and payloads cannot enter the sink.
    const { effect_index, fuel_remaining, operation, stage } = data;
    this.#write({ event, level,
      ...(Number.isSafeInteger(effect_index) && effect_index > 0 ? { effect_index } : {}),
      ...(Number.isSafeInteger(fuel_remaining) && fuel_remaining >= 0 ? { fuel_remaining } : {}),
      ...(typeof operation === "string" && operation.length <= 128
        && /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(operation) ? { operation } : {}),
      ...(stages.includes(stage) ? { stage } : {}),
    });
    return true;
  }

  #write(fields: Omit<SessionLogRecord, "kind" | "schema_version" | "session_id">): void {
    try {
      const pending: unknown = this.#sink(Object.freeze({ schema_version: 1, kind: "lese_log", session_id: this.sessionId,
        ...(this.#taskId === undefined ? {} : { task_id: this.#taskId }),
        ...(this.#stepIndex === undefined ? {} : { step_index: this.#stepIndex }), ...fields }));
      // A host may enqueue storage asynchronously. Never await it on the VM path.
      if (pending && typeof pending === "object" && "then" in pending) void Promise.resolve(pending).catch(() => {});
    } catch { /* Observer failures cannot grant, refuse or replay effects. */ }
  }
}

export function createSessionLog(options: SessionLogOptions): SessionLog { return new LogSubscription(options); }

/** @internal Bind native and agent records to the same admitted application task. */
export function taskLog(log: SessionLog | undefined, taskId: number, stepIndex?: number) {
  return log instanceof LogSubscription ? log.forTask(taskId, stepIndex) : undefined;
}

/** @internal Bind a private Wasm instance's events to its host session. */
export function wasmLogLine(log: SessionLog, line: string) {
  if (log instanceof LogSubscription) log.readRuntimeLine(line, "wasm");
}
