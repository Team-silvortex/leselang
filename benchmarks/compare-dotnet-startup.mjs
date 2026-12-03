// Compare explicit .NET runtimes using the same Consumer DLL and registered GUI worker.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import { cpus, release } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { publicationFixture, root, runConsumer, verifiedObservations } from "../scripts/registered-gui-consumers.mjs";
import { distribution, readTimings } from "./registered-gui-stats.mjs";
import { readWorkerPhases } from "./worker-phases.mjs";

const usage = "node benchmarks/compare-dotnet-startup.mjs WORKER CONSUMER_DLL BEFORE_DOTNET BEFORE_VERSION AFTER_DOTNET AFTER_VERSION [--mode profile|control] [--reverse] [--samples 30] [--warmup 3]";
const sides = ["before", "after"];
const hash = data => createHash("sha256").update(data).digest("hex");

function startupTotals(row) {
  let spawn = 0, startup = 0;
  for (const timings of Object.values(row.cases)) {
    for (const session of Object.values(timings)) {
      spawn += session.spawn_call_ns;
      startup += session.startup_ns;
    }
  }
  return { spawn_call_ns: spawn, ready_wait_ns: startup - spawn, startup_ns: startup };
}

// Pair by measured round, independent of which executable ran first.
// The startup totals include cancelled primaries and both fresh readback sessions.
export function summarizePairs(rows, profile) {
  const totals = sides.map(side => rows.filter(r => r.build === side)
    .sort((a, b) => a.round - b.round)
    .map(r => ({ round: r.round, suite_ns: r.suite_process_ns, ...(profile ? startupTotals(r) : {}) })));
  const [before, after] = totals;
  assert.ok(before.length > 0 && before.length === after.length, "incomplete pair");
  for (let i = 0; i < before.length; i++) {
    assert.ok(before[i].round === i + 1 && after[i].round === i + 1, "missing or duplicate round");
  }
  const results = {};
  for (const key of Object.keys(before[0]).filter(k => k !== "round")) {
    const left = before.map(r => r[key]), right = after.map(r => r[key]);
    results[key] = { before: distribution(left), after: distribution(right),
      paired_median_change_pct: left.every(n => n > 0)
        ? distribution(right.map((n, i) => (n / left[i] - 1) * 100)).p50 : null,
      faster_pairs: right.filter((n, i) => n < left[i]).length };
  }
  return results;
}

async function fileHashes(paths) {
  return Object.fromEntries(await Promise.all(Object.entries(paths)
    .map(async ([name, path]) => [name, hash(await readFile(path))])));
}

async function runtimeFiles(host, version) {
  const inventory = execFileSync(host, ["--list-runtimes"], { encoding: "utf8" });
  const installed = inventory.split(/\r?\n/).map(line => /^Microsoft\.NETCore\.App (\S+) \[(.+)\]$/.exec(line))
    .filter(match => match && match[1] === version);
  assert.equal(installed.length, 1, "expected exactly one installed Microsoft.NETCore.App " + version);
  const shared = join(installed[0][2], version);
  const library = name => process.platform === "win32" ? name + ".dll"
    : "lib" + name + (process.platform === "darwin" ? ".dylib" : ".so");
  const managed = ["System.Diagnostics.Process.dll", "System.Private.CoreLib.dll",
    "Microsoft.NETCore.App.deps.json", library("coreclr"), library("hostpolicy")];
  if (process.platform !== "win32") managed.push(library("System.Native"));
  const paths = { dotnet: host };
  for (const name of managed) paths[name] = join(shared, name);
  // The muxer selects hostfxr separately from the exact shared framework.
  // Include all installed hostfxr builds so a change of muxer resolution is visible.
  const fxr = join(dirname(host), "host", "fxr");
  const versions = (await readdir(fxr, { withFileTypes: true })).filter(entry => /^\d+\./.test(entry.name)
    && (entry.isDirectory() || entry.isSymbolicLink())).map(entry => entry.name).sort();
  assert.ok(versions.length > 0, "missing hostfxr");
  for (const tag of versions) paths["host/fxr/" + tag + "/" + library("hostfxr")] = join(fxr, tag, library("hostfxr"));
  return { version, sha256: await fileHashes(paths) };
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    mode: { type: "string", default: "profile" }, reverse: { type: "boolean", default: false },
    samples: { type: "string", default: "30" }, warmup: { type: "string", default: "3" },
    help: { type: "boolean", short: "h" },
  } });
  if (values.help) return console.log(usage);
  assert.ok(positionals.length === 6 && ["control", "profile"].includes(values.mode), usage);
  function count(name, min, max) {
    const n = Number(values[name]);
    assert.ok(/^\d+$/.test(values[name]) && Number.isInteger(n) && n >= min && n <= max, usage);
    return n;
  }
  const samples = count("samples", 1, 500), warmup = count("warmup", 0, 100);
  const profile = values.mode === "profile";
  const flag = profile ? "--profile-registered-gui" : "--benchmark-registered-gui";
  const [worker, consumer, before, after] = await Promise.all([0, 1, 2, 4].map(i => realpath(resolve(positionals[i]))));
  assert.ok(consumer.endsWith(".dll"), "expected the managed Consumer DLL");
  const hosts = { before, after };
  const versions = { before: positionals[3], after: positionals[5] };
  const fixture = JSON.parse(await readFile(publicationFixture, "utf8"));
  const expected = new Map(fixture.cases.map(c => [c.id, c.expected]));
  assert.ok(fixture.version === 1 && expected.size > 0 && expected.size === fixture.cases.length);
  for (const key of ["program", "read_draft", "read_publication"]) fixture[key] = resolve(dirname(publicationFixture), fixture[key]);

  async function inputs() {
    const inputs = { fixture: publicationFixture, program: fixture.program, read_draft: fixture.read_draft,
      read_publication: fixture.read_publication, worker };
    const name = basename(consumer, ".dll");
    for (const file of [basename(consumer), name + ".deps.json", name + ".runtimeconfig.json", "LeseLang.Operations.dll"]) {
      inputs[file] = join(dirname(consumer), file);
    }
    return { common: await fileHashes(inputs), before: await runtimeFiles(before, versions.before),
      after: await runtimeFiles(after, versions.after) };
  }
  const fingerprints = await inputs();
  const parent = join(root, "target/benchmarks");
  await mkdir(parent, { recursive: true });
  const output = await mkdtemp(join(parent, "dotnet-startup."));
  const workload = join(output, "workload.json");
  const started = new Date().toISOString();
  const rows = [];
  try {
    for (let i = -warmup; i < samples; i++) {
      const round = i < 0 ? i + warmup : i;
      const first = round % fixture.cases.length;
      const cases = [...fixture.cases.slice(first), ...fixture.cases.slice(0, first)];
      const ids = cases.map(c => c.id);
      await writeFile(workload, JSON.stringify({ ...fixture, cases }));
      const afterFirst = (round % 2 === 1) !== values.reverse;
      for (const build of afterFirst ? ["after", "before"] : sides) {
        const start = process.hrtime.bigint();
        const stdout = runConsumer(["dotnet", hosts[build], ["--fx-version", versions[build], "--roll-forward", "Disable", consumer, flag, worker, workload]]);
        const wall = Number(process.hrtime.bigint() - start);
        const observed = verifiedObservations(stdout, expected, "dotnet");
        assert.deepEqual([...observed.keys()], ids, "GUI observation order");
        const timings = profile ? readWorkerPhases(stdout, cases, "dotnet", wall) : readTimings(stdout, ids, "dotnet", wall);
        if (i >= 0) rows.push({ round: i + 1, build, consumer: "dotnet", suite_process_ns: wall, cases: Object.fromEntries(timings) });
      }
    }
  } finally {
    await unlink(workload).catch(err => { if (err.code !== "ENOENT") throw err; });
  }
  assert.deepEqual(await inputs(), fingerprints, "measured input changed during benchmark");
  const raw = rows.map(row => JSON.stringify(row) + "\n").join("");
  const version = (command, ...args) => execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
  const report = { suite: "dotnet-worker-startup", schema_version: 1, started_utc: started,
    revision: version("git", "rev-parse", "HEAD"), dirty_worktree: Boolean(version("git", "status", "--porcelain")),
    environment: { platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0]?.model,
      node: process.version },
    mode: values.mode, samples, warmup, reversed: values.reverse, cases_per_suite: expected.size,
    sessions_per_suite: expected.size * 3, inputs_sha256: fingerprints,
    samples_sha256: hash(raw), results: summarizePairs(rows, profile) };
  await writeFile(join(output, "samples.ndjson"), raw);
  await writeFile(join(output, "summary.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
