// Standalone Consumer process and observation checks shared across host profiles.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));

export async function observationDirectory(name, env = process.env) {
  const parent = env.DEV_EVIDENCE_DIR || join(root, "target/verification");
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, name + "."));
}

export function runtimePaths(benchmark = false) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const native = join(root, "target", benchmark ? "release" : "lean");
  const dotnet = join(root, "target/dotnet/bin/LeseLang.Consumer", benchmark ? "release" : "debug");
  return {
    worker: join(native, "leselang-agent-worker" + suffix),
    dotnet: join(dotnet, "LeseLang.Consumer" + suffix),
  };
}

export function runConsumer([name, executable, args]) {
  const run = spawnSync(executable, args, { encoding: "utf8", cwd: root, timeout: 180_000 });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`${name} exited with ${run.signal ?? run.status}\n${run.stderr.slice(-4000)}\n${run.stdout.slice(-2000)}`);
  return run.stdout;
}

export function recordsWithPrefix(stdout, prefix, name) {
  const records = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.startsWith(prefix)) continue;
    const record = JSON.parse(line.slice(prefix.length));
    assert.ok(typeof record.id === "string" && !records.has(record.id), `${name}: invalid or repeated id ${record.id}`);
    records.set(record.id, record);
  }
  return records;
}

export function verifiedObservations(stdout, expected, name, prefix) {
  const records = recordsWithPrefix(stdout, prefix, name);
  const observed = new Map(Array.from(records, ([id, record]) => [id, record.observed]));
  assert.deepEqual(observed, expected, `${name}: missing case or observations differ from fixture`);
  return observed;
}

// Nested TAP tests indent diagnostics. Only diagnostic lines count as evidence.
export function verifiedTapObservations(tap, expected, name, prefix) {
  return verifiedObservations(tap.replace(/^[ \t]+# /gm, "# "), expected, name, "# " + prefix);
}
