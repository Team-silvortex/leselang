export interface WorkerPhases {
  readonly compile_ns: number;
  readonly vm_local_ns: number;
  readonly exchange_ns: number;
  readonly exchange_count: number;
}

export interface NodeGuiWorkerProfile {
  readonly wall_ns: number;
  readonly startup_ns: number;
  /** Synchronous spawn() duration, included in startup_ns. */
  readonly spawn_call_ns: number;
  readonly shutdown_ns: number;
  readonly request_count: number;
  readonly worker_profile: WorkerPhases | null;
}

/** One host clock per profiled child. Worker fields are elapsed durations on its own clock. */
class WorkerClock {
  protected readonly start = process.hrtime.bigint();
  protected spawnReturnedAt?: bigint;
  readyAt?: bigint;
  protected stopAt?: bigint;

  spawnReturned(): void {
    this.spawnReturnedAt = process.hrtime.bigint();
  }

  ready(): void {
    if (this.readyAt !== undefined) throw new Error("node_worker_duplicate_ready");
    this.readyAt = process.hrtime.bigint();
  }

  stop(): void {
    this.stopAt ??= process.hrtime.bigint();
  }
}

export class GuiWorkerClock extends WorkerClock {
  private worker: WorkerPhases | null = null;

  report(fields: Record<string, unknown>, requestCount: number): void {
    const { compile_ns, vm_local_ns, exchange_ns, exchange_count } = fields;
    const duration = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
    if (!duration(compile_ns) || !duration(vm_local_ns) || !duration(exchange_ns) || exchange_count !== requestCount) {
      throw new Error("node_worker_invalid_profile");
    }
    this.worker = { compile_ns, vm_local_ns, exchange_ns, exchange_count: requestCount };
    this.stopAt = process.hrtime.bigint();
  }

  cancel(): void {
    this.stopAt = process.hrtime.bigint();
    this.worker = null;
  }

  finish(close: bigint, requestCount: number): NodeGuiWorkerProfile {
    if (this.spawnReturnedAt === undefined || this.readyAt === undefined || this.stopAt === undefined) {
      throw new Error("node_worker_incomplete_profile");
    }
    return {
      wall_ns: Number(close - this.start),
      startup_ns: Number(this.readyAt - this.start),
      spawn_call_ns: Number(this.spawnReturnedAt - this.start),
      shutdown_ns: Number(close - this.stopAt),
      request_count: requestCount,
      worker_profile: this.worker,
    };
  }
}

export interface OperationWorkerPhases {
  readonly compile_ns: number | null;
  readonly vm_local_ns: number | null;
  readonly exchange_ns: number;
  readonly exchange_count: number;
  readonly effects_accepted: number;
}

export interface NodeOperationWorkerProfile {
  readonly wall_ns: number;
  readonly startup_ns: number | null;
  readonly spawn_call_ns: number;
  readonly shutdown_ns: number | null;
  readonly request_count: number;
  /** Time from request delivery to reply submission. Null if a handler never submitted its reply. */
  readonly handler_ns: number | null;
  readonly worker_profile: OperationWorkerPhases | null;
}

const duration = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

export class OperationWorkerClock extends WorkerClock {
  private handlerStart?: bigint;
  private handled = 0n;
  private worker: OperationWorkerPhases | null = null;

  request(): void {
    this.handlerStart = process.hrtime.bigint();
  }

  reply(): void {
    if (this.handlerStart === undefined) return;
    this.handled += process.hrtime.bigint() - this.handlerStart;
    this.handlerStart = undefined;
  }

  terminal(fields: unknown, requestCount: number, success: boolean): void {
    this.stop();
    if (!fields || typeof fields !== "object" || Array.isArray(fields) || Object.keys(fields).length !== 5) return;
    const { compile_ns, vm_local_ns, exchange_ns, exchange_count, effects_accepted } = fields as Record<string, unknown>;
    if (!(compile_ns === null || duration(compile_ns)) || !(vm_local_ns === null || duration(vm_local_ns)) ||
        !duration(exchange_ns) || exchange_count !== requestCount || !duration(effects_accepted) ||
        effects_accepted > requestCount || (success && (effects_accepted !== requestCount || compile_ns === null || vm_local_ns === null))) return;
    this.worker = { compile_ns, vm_local_ns, exchange_ns, exchange_count: requestCount, effects_accepted };
  }

  summary(close: bigint, requestCount: number, acceptWorker: boolean): NodeOperationWorkerProfile {
    return {
      wall_ns: Number(close - this.start),
      startup_ns: this.readyAt === undefined ? null : Number(this.readyAt - this.start),
      spawn_call_ns: Number(this.spawnReturnedAt! - this.start),
      shutdown_ns: this.stopAt === undefined ? null : Number(close - this.stopAt),
      request_count: requestCount,
      handler_ns: this.handlerStart === undefined ? Number(this.handled) : null,
      worker_profile: acceptWorker ? this.worker : null,
    };
  }
}
