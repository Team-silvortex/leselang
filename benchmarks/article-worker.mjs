import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadArticleConsumer } from "./article-consumer.mjs";

/** One Node process and application, one describe child and one VM child per publication. */
const { positionals, values } = parseArgs({ allowPositionals: true,
  options: { "worker-phases": { type: "boolean" }, "consumer-dir": { type: "string" } } });
const [entry, binary, count = "5"] = positionals;
assert.ok(entry && binary && /^[1-9]\d{0,2}$/.test(count) && positionals.length <= 3,
"Usage: node benchmarks/article-worker.mjs SDK_DIST/index.js WORKER [RUNS] [--worker-phases] [--consumer-dir DIR]");
const profile = values["worker-phases"];
const { sdk, sdkUrl, createArticleApplication, createArticleCatalog, catalogLoadNs } =
  await loadArticleConsumer(entry, values["consumer-dir"]);
const { createNodeAgentTransport } = await import(new URL("./node/index.js", sdkUrl));

const article = createArticleApplication();
const scopes = new Set();
let reads = 0, submissions = 0, descriptions = 0, describeStart, baseDescribeNs, catalogNs, workerProfile, times;
const now = process.hrtime.bigint;
const carrier = createNodeAgentTransport({ executable: resolve(binary), executionReports: "v1",
  catalog(base) {
    const start = now();
    baseDescribeNs = Number(start - describeStart);
    const catalog = createArticleCatalog(base);
    catalogNs = Number(now() - start);
    return catalog;
  }, ...(profile ? { onWorkerProfile(sample) { workerProfile = sample; } } : {}) });
const host = sdk.createRegisteredAgentHost({ window: "benchmark", epoch: randomUUID(),
  executionReports: "v1", observations: { before: "objects_before", after: "objects_after" },
  application: { ...article, observe() { reads++; return article.observe(); } },
  transport: { ...carrier, describe(signal) { descriptions++; describeStart = now(); return carrier.describe(signal); },
    execute(run, signal) { submissions++; scopes.add(run.scope.session); return carrier.execute(run, signal); } } });
const session = new sdk.AgentSession({ host, provider: sdk.createSemanticProvider(),
  onEvent(event) { times[event.phase] = now(); } });
try {
  for (let i = 1; i <= Number(count); i++) {
    times = {};
    baseDescribeNs = catalogNs = workerProfile = undefined;
    const values = { title: `Review ${i}`, content: `Reviewed 草稿 ${i}` };
    const message = "task publish_article:" + JSON.stringify(values);
    const start = now();
    const outcome = await session.submit(message);
    const end = now();
    assert.equal(outcome.status, "verified", outcome.error);
    assert.equal(outcome.plan.task, "publish_article");
    assert.deepEqual({ ...outcome.plan.arguments }, values);
    const report = JSON.parse(outcome.report);
    assert.equal(report.effects, 12);
    assert.deepEqual(report.result, { type: "boolean", value: true });
    assert.equal(descriptions, i);
    assert.equal(submissions, i);
    assert.equal(scopes.size, i);
    assert.equal(reads, 2 * i);
    assert.deepEqual(article.snapshot(), { ...values, savedTitle: values.title, savedContent: values.content,
      publishes: i, otherClicks: 0 });
    assert.ok(catalogNs > 0);
    if (profile) {
      assert.ok(workerProfile?.worker_profile);
      // Four controls need one list, four finds and four initial reads, then four final reads.
      assert.equal(workerProfile.request_count, 9 + report.effects + 4);
      assert.equal(workerProfile.worker_profile.exchange_count, workerProfile.request_count);
    }
    const record = { mode: "real_worker", sample: i, host: i === 1 ? "first" : "repeat",
      node: process.version, effects: report.effects, application_reads: 2, publications: 1,
      wall_ns: Number(end - start), describe_ns: Number(times.planning - times.describing),
      base_describe_ns: baseDescribeNs, catalog_authoring_ns: catalogNs,
      ...(i === 1 ? { catalog_load_ns: catalogLoadNs } : {}),
      plan_ns: Number(times.executing - times.planning), execute_ns: Number(times.verifying - times.executing),
      verify_ns: Number(times.verified - times.verifying), ...(workerProfile ? { profile: workerProfile } : {}) };
    await new Promise((done, fail) => process.stdout.write(JSON.stringify(record) + "\n", error => error ? fail(error) : done()));
  }
} finally { session.cancel(); host.close(); }
