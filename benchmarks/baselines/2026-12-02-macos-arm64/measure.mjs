// Reproduce the paired worker measurements using two already built checkouts.
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readTimings } from "../../registered-gui-stats.mjs";
import { readWorkerPhases } from "../../worker-phases.mjs";
import { runConsumer, verifiedObservations } from "../../../scripts/registered-gui-consumers.mjs";

const [before, after, selection = "both"] = process.argv.slice(2);
assert.ok(before && after && ["both", "profile", "control"].includes(selection),
  "Usage: node measure.mjs BEFORE_CHECKOUT AFTER_CHECKOUT [both|profile|control]");
const consumers = await Promise.all([before, after].map(dir =>
  import(pathToFileURL(resolve(dir, "scripts/registered-gui-consumers.mjs")))));
const fixturePath = consumers[1].publicationFixture;
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
for (const key of ["program", "read_draft", "read_publication"]) {
  fixture[key] = resolve(dirname(fixturePath), fixture[key]);
}
const expected = new Map(fixture.cases.map(c => [c.id, c.expected]));
const output = await mkdtemp(resolve(after, "target/benchmarks/worker-pairs."));
const workload = join(output, "workload.json");
console.log(output);
try {
  for (const mode of selection === "both" ? ["profile", "control"] : [selection]) {
    const flag = mode === "profile" ? "--profile-registered-gui" : "--benchmark-registered-gui";
    const builds = consumers.map(lib => new Map(lib.consumerCommands(workload, flag).map(cmd => [cmd[0], cmd])));
    for (const build of builds) {
      const args = build.get("node")[2];
      args[0] = await realpath(args[0]); // The fixture detects its CLI entry by URL.
    }
    const rows = [];
    for (let i = -3; i < 30; i++) {
      const round = i < 0 ? i + 3 : i;
      const first = round % fixture.cases.length;
      const cases = [...fixture.cases.slice(first), ...fixture.cases.slice(0, first)];
      await writeFile(workload, JSON.stringify({ ...fixture, cases }));
      const hosts = round % 2 === 0 ? ["node", "dotnet"] : ["dotnet", "node"];
      const order = round % 2 === 0 ? [0, 1] : [1, 0];
      for (const host of hosts) {
        for (const index of order) {
          const start = process.hrtime.bigint();
          const stdout = runConsumer(builds[index].get(host));
          const wall = Number(process.hrtime.bigint() - start);
          verifiedObservations(stdout, expected, host);
          const timings = mode === "profile" ? readWorkerPhases(stdout, cases, host, wall)
            : readTimings(stdout, cases.map(c => c.id), host, wall);
          if (i >= 0) rows.push({ round: i + 1, build: index ? "after" : "before", consumer: host,
            suite_process_ns: wall, cases: Object.fromEntries(timings) });
        }
      }
      if (i >= 0 && (i + 1) % 10 === 0) console.log(`${mode}: ${i + 1}/30`);
    }
    assert.equal(rows.length, 120);
    await writeFile(join(output, mode + ".ndjson"), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  }
} finally {
  await unlink(workload).catch(err => { if (err.code !== "ENOENT") throw err; });
}
