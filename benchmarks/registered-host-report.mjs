import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { distribution } from "./registered-gui-stats.mjs";

const catalog = await readFile(new URL("../fixtures/host-semantics/tauri-article-semantics-v3.json", import.meta.url), "utf8");
const args = { title: 'Review "A"', content: "草稿 ✓\nReviewed" };
const sizes = [4, 48];
const rounds = 16, runs = 24, warmup = 64;

function workload(size, outcome = "accepted") {
  const row = (identifier, role, title, value) => ({ identifier, role, title, value,
    enabled: true, editable: role === "text_field", clicks: 0 });
  const before = [row("title", "text_field", "Article title", "Draft"),
    row("content", "text_field", "Article content", "Draft content"),
    row("publish", "button", "Publish", ""), row("other", "button", "Other action", "")];
  for (let i = before.length; i < size; i++) before.push(row(`field_${i}`, "text_field", `Field ${i}`, "Unchanged"));
  const after = structuredClone(before);
  after[0].value = args.title;
  after[1].value = args.content;
  Object.assign(after[2], { title: args.title, value: args.content, clicks: 1 });
  const reportedAfter = [...after];
  if (outcome === "ambiguous") reportedAfter[1] = { ...after[1], identifier: "title" };
  const wire = JSON.stringify({ schema_version: 1, kind: "tauri_task_run", profile: "tauri.article",
    effects: 12, fuel_remaining: 9000, result: { type: "boolean", value: true }, native_before: before, native_after: reportedAfter });
  return { before, after, wire };
}

function articleHost(sdk, epoch, application, execute) {
  return sdk.createRegisteredAgentHost({ window: "article", epoch,
    observations: { before: "native_before", after: "native_after" },
    application,
    transport: { async describe() { return catalog; }, execute, reply() {}, cancel() {}, close() {} },
  });
}

async function harness(sdk, size, epoch, mode) {
  const { before, after, wire } = workload(size);
  const direct = mode === "--application-direct";
  const withApplication = direct || mode === "--application-host";
  const plan = sdk.prepareSemanticCatalog(catalog).prepare("publish_article", args).plan;
  const signal = new AbortController().signal;
  const states = rows => rows.map(({ identifier, ...state }) => state);
  const initial = withApplication ? states(before) : before;
  const published = withApplication ? states(after) : after;
  let visible = initial, reads = 0, submissions = 0;
  let application = { attach() {}, detach() {}, observe() { reads++; return visible; } };
  const controlReads = [];
  if (withApplication) {
    const controls = Object.fromEntries(before.map(({ identifier }, index) => {
      controlReads.push(0);
      return [identifier, { read() { controlReads[index]++; return visible[index]; } }];
    }));
    const registered = sdk.createRegisteredApplication(controls);
    application = direct ? registered : { attach: registered.attach, detach: registered.detach,
      observe() { reads++; return registered.observe(); } };
  }
  const host = articleHost(sdk, epoch, application, async () => { submissions++; visible = published; return wire; });
  await host.describe(signal);

  // A readback changed after completion must disagree with the fixed wire evidence.
  visible = initial;
  const report = await host.execute(plan, signal);
  visible = initial;
  assert.deepEqual(host.verifyDetailed(report, plan, signal),
    { verified: false, diagnostic: { code: "after_observation_mismatch" } });

  return { metadata: { controls: size, report_bytes: Buffer.byteLength(wire),
    ...(withApplication ? { mode: direct ? "application_direct" : "application_host" } : {}) }, samples: [], close: () => host.close(),
    async batch(count) {
      reads = submissions = 0;
      controlReads.fill(0);
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) {
        visible = initial;
        const report = await host.execute(plan, signal);
        assert.equal(report, wire);
        assert.equal(host.verifyDetailed(report, plan, signal).verified, true);
      }
      const elapsed = process.hrtime.bigint() - start;
      assert.equal(submissions, count);
      if (!direct) assert.equal(reads, 2 * count);
      // Each reader runs before execution, during Bridge registration, and at final readback.
      for (const calls of controlReads) assert.equal(calls, 3 * count);
      return Number(elapsed) / count;
    } };
}

function expectedSnapshot(rows) {
  const sorted = [...rows].sort((a, b) => a.identifier < b.identifier ? -1 : a.identifier > b.identifier ? 1 : 0);
  return JSON.stringify(sorted, Object.keys(rows[0]).sort());
}

function snapshotHarness(snapshots, size) {
  const { after } = workload(size);
  const input = structuredClone(after);
  const expected = expectedSnapshot(after);
  const captured = snapshots(input);
  assert.equal(captured, expected);
  input[0].value = "A later edit";
  assert.notEqual(snapshots(input), captured);
  input[0].value = after[0].value;

  return { metadata: { controls: size, mode: "snapshots", snapshot_bytes: Buffer.byteLength(expected) }, samples: [],
    batch(count) {
      let totalLength = 0, last;
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) {
        last = snapshots(input);
        totalLength += last.length;
      }
      const elapsed = process.hrtime.bigint() - start;
      assert.equal(totalLength, expected.length * count);
      assert.equal(last, expected);
      assert.deepEqual(input, after);
      return Number(elapsed) / count;
    } };
}

function applicationObservationHarness(createRegisteredApplication, size) {
  const { before, after } = workload(size);
  const states = rows => rows.map(({ identifier, ...state }) => state);
  let visible = states(before), readOrder = [];
  const reads = new Array(size).fill(0);
  const application = createRegisteredApplication(Object.fromEntries(before.map(({ identifier }, index) => [
    identifier, { read() {
      reads[index]++;
      readOrder?.push(identifier);
      return visible[index];
    } },
  ])));

  const initial = application.observe();
  assert.deepEqual(initial, before);
  assert.deepEqual(readOrder, before.map(row => row.identifier));
  readOrder = undefined;
  visible = states(after);
  assert.deepEqual(application.observe(), after);
  assert.deepEqual(initial, before);

  return { metadata: { controls: size, mode: "application_observe" }, samples: [],
    batch(count) {
      reads.fill(0);
      const results = new Array(count);
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) results[i] = application.observe();
      const elapsed = process.hrtime.bigint() - start;
      for (const calls of reads) assert.equal(calls, count);
      for (const rows of results) {
        assert.deepEqual(rows, after);
        rows[0].value = "Caller edit";
      }
      assert.equal(visible[0].value, after[0].value);
      return Number(elapsed) / count;
    } };
}

function reportObservationsHarness(observations, readReport, size) {
  const { before, after, wire } = workload(size);
  const fields = { before: "native_before", after: "native_after" };
  const expected = { before: expectedSnapshot(before), after: expectedSnapshot(after) };
  const original = readReport(wire);
  assert.ok(original);
  return { metadata: { controls: size, mode: "report_observations", report_bytes: Buffer.byteLength(wire) }, samples: [],
    batch(count) {
      const inputs = Array.from({ length: count }, () => readReport(wire));
      assert.ok(inputs.every(report => report !== null));
      const results = new Array(count);
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) results[i] = observations(inputs[i], fields);
      const elapsed = process.hrtime.bigint() - start;
      for (let i = 0; i < count; i++) {
        assert.deepEqual(results[i], expected);
        assert.deepEqual(inputs[i], original);
      }
      return Number(elapsed) / count;
    } };
}

function reportReadHarness(readReport, size, outcome) {
  const { wire } = workload(size);
  const rejected = outcome === "rejected";
  const input = rejected ? JSON.stringify({ note: "🌿".repeat(1024) + "x", ...JSON.parse(wire) }) : wire;
  // This fixture uses only exact integer tokens. Match the reader's owned types.
  const expected = rejected ? null : JSON.parse(wire, (_, value) => {
    if (typeof value === "number") return BigInt(value);
    if (value && typeof value === "object" && !Array.isArray(value)) return Object.assign(Object.create(null), value);
    return value;
  });
  return { metadata: { controls: size, mode: "read_report", outcome, report_bytes: Buffer.byteLength(input) }, samples: [],
    batch(count) {
      const results = new Array(count);
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) results[i] = readReport(input);
      const elapsed = process.hrtime.bigint() - start;
      for (const report of results) assert.deepEqual(report, expected);
      return Number(elapsed) / count;
    } };
}

async function reportVerificationHarness(sdk, prepared, readReport, size, outcome, epoch) {
  const { before, after, wire } = workload(size, outcome);
  const expected = outcome === "ambiguous"
    ? { verified: false, diagnostic: { code: "predicate_evidence_invalid", predicate: "title_input" } }
    : { verified: true };
  let visible = before, submissions = 0;
  const host = articleHost(sdk, epoch, { attach() {}, detach() {}, observe: () => visible },
    async () => { submissions++; visible = after; return wire; });
  const signal = new AbortController().signal;
  try {
    await host.describe(signal);
    const report = await host.execute(prepared.plan, signal);
    assert.equal(report, wire);
    assert.deepEqual(host.verifyDetailed(report, prepared.plan, signal), expected);
    assert.equal(submissions, 1);
    assert.equal(visible[2].clicks, 1);
  } finally { host.close(); }

  return { metadata: { controls: size, mode: "verify_report", outcome, report_bytes: Buffer.byteLength(wire) }, samples: [],
    batch(count) {
      // Each verification receives a fresh owned report, as it would after transport.
      const inputs = Array.from({ length: count }, () => readReport(wire));
      assert.ok(inputs.every(report => report !== null));
      const results = new Array(count);
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) results[i] = prepared.checkReport(inputs[i]);
      const elapsed = process.hrtime.bigint() - start;
      for (const result of results) assert.deepEqual(result, expected);
      return Number(elapsed) / count;
    } };
}

const entries = process.argv.slice(2);
const mode = entries[0]?.startsWith("--") ? entries.shift() : undefined;
assert.ok([undefined, "--snapshots", "--application-observe", "--application-host", "--application-direct",
  "--report-observations", "--read-report", "--verify-report"].includes(mode), "Unknown benchmark mode");
assert.ok(entries.length <= 2, "Supply up to two compiled SDK index.js paths");
if (entries.length === 0) entries.push(fileURLToPath(new URL("../packages/javascript/dist/index.js", import.meta.url)));
const builds = [];
for (const [index, entry] of entries.entries()) {
  const url = pathToFileURL(resolve(entry));
  let cases;
  if (mode === "--verify-report") {
    const sdk = await import(url);
    const { compileSemanticCatalog } = await import(new URL("./semantics/index.js", url));
    const { readReport } = await import(new URL("./semantics/report.js", url));
    const prepared = compileSemanticCatalog(catalog).prepare("publish_article", args);
    cases = await Promise.all(sizes.flatMap(size => ["accepted", "ambiguous"].map(outcome =>
      reportVerificationHarness(sdk, prepared, readReport, size, outcome, `verify_${index}_${size}_${outcome}`))));
  } else if (mode === "--read-report") {
    const { readReport } = await import(new URL("./semantics/report.js", url));
    cases = sizes.flatMap(size => ["accepted", "rejected"].map(outcome => reportReadHarness(readReport, size, outcome)));
  } else if (mode === "--snapshots") {
    const { snapshots } = await import(new URL("./agent/registered-evidence.js", url));
    cases = sizes.map(size => snapshotHarness(snapshots, size));
  } else if (mode === "--application-observe") {
    const { createRegisteredApplication } = await import(url);
    cases = sizes.map(size => applicationObservationHarness(createRegisteredApplication, size));
  } else if (mode === "--report-observations") {
    const { observations } = await import(new URL("./agent/registered-evidence.js", url));
    const { readReport } = await import(new URL("./semantics/report.js", url));
    cases = sizes.map(size => reportObservationsHarness(observations, readReport, size));
  } else {
    const sdk = await import(url);
    cases = await Promise.all(sizes.map(size => harness(sdk, size, `bench_${index}_${size}`, mode)));
  }
  builds.push({ entry, cases });
}
for (const build of builds) for (const workload of build.cases) await workload.batch(warmup);
const order = builds[0].cases.map((_, i) => i);
for (let round = 0; round < rounds; round++) {
  for (const i of round % 2 ? [...order].reverse() : order) {
    for (const build of round % 2 ? [...builds].reverse() : builds) {
      const workload = build.cases[i];
      workload.samples.push(await workload.batch(runs));
    }
  }
}
for (const { entry, cases } of builds) {
  for (const workload of cases) {
    workload.close?.();
    console.log(JSON.stringify({ entry, node: process.version, ...workload.metadata,
      warmup, rounds, runs_per_round: runs, ns_per_run: distribution(workload.samples), batch_ns_per_run: workload.samples }));
  }
}
