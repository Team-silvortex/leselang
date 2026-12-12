/** Explicit application reason for one interrupted scalar Effect. No commit status is implied. */
export interface OperationInterruption {
  readonly operation: string;
  /** One-based serial within this run. */
  readonly requestId: number;
  readonly code: string;
}

// Only the originating handler and execution can attach evidence. Never inspect
// application exceptions or infer a reason from the worker's error text.
const handlers = new WeakMap<object, { signal: AbortSignal; code: string }>();
const runs = new WeakMap<object, { signal: AbortSignal; reason: OperationInterruption }>();

export function interruptedHandler(signal: AbortSignal, code: string): Error {
  const error = new Error("operation_interrupted");
  handlers.set(error, { signal, code });
  return error;
}

export function handlerReason(error: unknown, signal: AbortSignal): string | undefined {
  const entry = handlers.get(error as object);
  return entry?.signal === signal ? entry.code : undefined;
}

export function recordInterruption(error: object, signal: AbortSignal, reason: OperationInterruption): void {
  runs.set(error, { signal, reason: Object.freeze(reason) });
}

/** Read a host-declared reason from the original execute or executeProfiled rejection. */
export function getOperationInterruption(error: unknown): OperationInterruption | undefined {
  return runs.get(error as object)?.reason;
}

export function sessionInterruption(error: unknown, signal: AbortSignal): OperationInterruption | undefined {
  const entry = runs.get(error as object);
  return entry?.signal === signal ? entry.reason : undefined;
}
