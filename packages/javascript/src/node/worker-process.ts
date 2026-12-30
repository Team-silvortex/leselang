import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { clearTimeout, setTimeout } from "node:timers";

type Exit = (code: number | null, signal: NodeJS.Signals | null) => void;
interface TaskEvents {
  stdout(chunk: Buffer): void;
  stderr(chunk: Buffer): void;
  end(): void;
  fail(reason: Error): void;
  exit: Exit;
  close: Exit;
}

const IDLE_MS = 1000;
const MAX_TASKS = 64;

/** One set of pipe listeners per child. An idle process owns no task callbacks. */
export class WorkerProcess {
  readonly challenges = new Set<string>();
  nextChallenge?: string;
  task?: TaskEvents;
  #completed = 0;
  #expires = 0;
  #retired = false;
  #timer?: ReturnType<typeof setTimeout>;
  #onIdle?: () => void;

  constructor(readonly child: ChildProcessWithoutNullStreams) {
    const fail = (code: string) => this.task ? this.task.fail(new Error(code)) : this.discard();
    child.stdin.on("error", () => fail("node_worker_write_failed"));
    child.stdout.on("error", () => fail("node_worker_read_failed"));
    child.stderr.on("error", () => fail("node_worker_read_failed"));
    child.on("error", () => fail("node_worker_spawn_failed"));
    child.stdout.on("data", chunk => this.task ? this.task.stdout(chunk) : this.discard());
    child.stderr.on("data", chunk => this.task ? this.task.stderr(chunk) : this.discard());
    child.stdout.once("end", () => this.task ? this.task.end() : this.discard());
    child.once("exit", (code, signal) => this.task ? this.task.exit(code, signal) : this.discard());
    child.once("close", (code, signal) => {
      this.task?.close(code, signal);
      this.task = undefined;
      clearTimeout(this.#timer);
    });
  }

  /** A scoped terminal ends this task. Never carry over its callbacks or authority. */
  park(): boolean {
    this.task = undefined;
    if (++this.#completed >= MAX_TASKS) {
      this.discard();
      return false;
    }
    this.#expires = performance.now() + IDLE_MS;
    // Reuse only the child-bound callback. Each idle period gets a fresh deadline.
    this.#timer = setTimeout(this.#onIdle ??= () => this.discard(), IDLE_MS);
    return true;
  }

  resume(): boolean {
    if (this.#retired) return false;
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const { child } = this;
    if (performance.now() < this.#expires && child.exitCode === null && child.signalCode === null &&
      child.stdin.writable && child.stdout.readable) return true;
    this.discard();
    return false;
  }

  discard(): void {
    if (this.#retired) return;
    this.#retired = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.challenges.clear();
    const { child } = this;
    // EOF between runs lets the worker exit normally. Bound cleanup even
    // when an unresponsive executable or a descendant keeps its pipes open.
    child.stdin.end();
    this.#timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        try { child.kill("SIGKILL"); } catch { /* Already detached. */ }
      }
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }, 100);
  }
}
