// A private, bounded pipe for independent Rust participants. No caller
// controls the executable, startup arguments or frame IDs.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const suffix = process.platform === "win32" ? ".exe" : "";
const limit = 32 * 1024;

export function startNativeParticipant(args, receive, close) {
  const name = args[0] === "catalog" ? "examples/directory_catalog" : "leselang-job-authority";
  const binary = fileURLToPath(new URL("../../../../target/lean/" + name + suffix, import.meta.url));
  const child = spawn(binary, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const frame = Buffer.alloc(limit);
  let size = 0;
  const invalid = () => close(new Error("invalid_job_frame"));
  child.stdin.on("error", () => close());
  child.stdout.on("error", () => close());
  child.stdout.once("end", () => close());
  child.stdout.on("data", chunk => {
    for (let start = 0; start < chunk.length;) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      if (size + end - start >= limit) return invalid();
      size += chunk.copy(frame, size, start, end);
      if (newline < 0) return;
      try {
        const raw = decoder.decode(frame.subarray(0, size));
        const message = JSON.parse(raw);
        if (JSON.stringify(message) !== raw ||
            !["ready", "error", "snapshot", "paused", "result", "authorize"].includes(message?.type)) return invalid();
        receive(message);
      } catch { return invalid(); }
      start = end + 1;
      size = 0;
    }
  });
  return {
    child,
    send(message) {
      const line = JSON.stringify(message) + "\n";
      if (Buffer.byteLength(line) > limit) return invalid();
      if (!child.stdin.writable) return close();
      child.stdin.write(line);
    },
  };
}
