// The launcher owns this pipe. Its private commands include inspection and
// changes to the local grant. Expose only the paired task to a caller.
import childProcess from "node:child_process";
import { fileURLToPath } from "node:url";

const suffix = process.platform === "win32" ? ".exe" : "";
const executable = fileURLToPath(new URL("../../../target/lean/examples/ticket_endpoint" + suffix, import.meta.url));
const limit = 32 * 1024;

type Reply = { ok: true; [key: string]: unknown } | { ok: false; error: string };
interface Pending {
  resolve(reply: Reply): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export function openTicketProcess(options: { allowQueue: boolean; executable?: string }) {
  if (options?.allowQueue !== true) throw new Error("handoff_denied");
  const child = childProcess.spawn(options.executable ?? executable, ["--allow-queue"],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const frame = Buffer.alloc(limit);
  let pending: Pending | undefined;
  let offset = 0, retired = false;

  function retire(reason = "ticket_process_closed") {
    if (retired) return;
    retired = true;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
      pending = undefined;
    }
    // Stop accepting results immediately, then allow the source to observe
    // EOF. A wedged child or an inherited pipe cannot keep close() pending.
    child.stdin.end();
    const grace = setTimeout(() => {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      child.stdin.destroy();
      child.stdout.destroy();
    }, 250);
    void closed.then(() => clearTimeout(grace));
  }
  const stop = () => retire();
  child.on("error", stop);
  child.once("exit", stop);
  child.once("close", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  child.stdout.once("end", stop);
  child.stdout.on("data", (chunk: Buffer) => {
    const newline = chunk.indexOf(10);
    const n = newline < 0 ? chunk.length : newline;
    if (!pending || offset + n > limit || (newline >= 0 && newline !== chunk.length - 1)) {
      return retire("ticket_process_frame");
    }
    chunk.copy(frame, offset, 0, n);
    offset += n;
    if (newline < 0) return;
    try {
      const raw = decoder.decode(frame.subarray(0, offset));
      const reply = JSON.parse(raw);
      // This private Rust peer emits compact JSON. Round-trip before handing
      // fields to the SDK so duplicate keys and coerced numbers cannot pass.
      if (typeof reply?.ok !== "boolean" || (!reply.ok && typeof reply.error !== "string")
        || JSON.stringify(reply) !== raw) return retire("ticket_process_frame");
      clearTimeout(pending.timer);
      pending.resolve(reply);
      pending = undefined;
      offset = 0;
    } catch { retire("ticket_process_frame"); }
  });

  return Object.freeze({
    async request(command: Record<string, unknown>): Promise<Reply> {
      const raw = JSON.stringify(command);
      if (retired) throw new Error("ticket_process_closed");
      if (pending) throw new Error("ticket_process_busy");
      if (Buffer.byteLength(raw) > limit) throw new Error("ticket_process_frame");
      return new Promise<Reply>((resolve, reject) => {
        const timer = setTimeout(() => retire("ticket_process_timeout"), 15_000);
        pending = { resolve, reject, timer };
        child.stdin.write(raw + "\n");
      });
    },
    close() { stop(); return closed; },
  });
}
