import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { loadArticleConsumer } from "./article-consumer.mjs";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { "consumer-dir": { type: "string" } } });
const [entry, binary, count = "5", input = "wire"] = positionals;
assert.ok(entry && binary && /^[1-9]\d{0,2}$/.test(count) && ["wire", "object"].includes(input) && positionals.length <= 4,
"Usage: node benchmarks/article-catalog.mjs SDK_DIST/index.js WORKER [RUNS [wire|object]] [--consumer-dir DIR]");
const { sdk, createArticleCatalog, catalogLoadNs } = await loadArticleConsumer(entry, values["consumer-dir"]);
const wire = execFileSync(resolve(binary), ["--describe"], { encoding: "utf8", timeout: 5000, maxBuffer: 256 * 1024 });
const base = input === "wire" ? wire : JSON.parse(wire);
const fixture = (name) => readFile(new URL(`../fixtures/host-semantics/${name}`, import.meta.url), "utf8");
const [catalogFile, source] = await Promise.all([fixture("multi-input-semantics-v3.json"), fixture("multi-input-save.lese")]);
assert.ok(catalogFile.endsWith("\n"));
const golden = catalogFile.slice(0, -1);
const records = [];
let authored;
for (let i = 1; i <= Number(count); i++) {
  const start = process.hrtime.bigint();
  authored = createArticleCatalog(base);
  const elapsed = Number(process.hrtime.bigint() - start);
  assert.equal(authored, golden);
  records.push({ mode: "article_catalog", input, sample: i, host: i === 1 ? "first" : "repeat",
    node: process.version, catalog_authoring_ns: elapsed, ...(i === 1 ? { catalog_load_ns: catalogLoadNs } : {}) });
}
if (input === "object") assert.deepEqual(base, JSON.parse(wire));
const prepared = sdk.prepareSemanticCatalog(authored).prepare("publish_article", { title: "literal title", content: "literal content" });
assert.equal(prepared.plan.source, source);
assert.equal(prepared.expectedEffects, 12);
assert.deepEqual(prepared.checks, ["title_input", "content_input", "saved_title", "saved_content", "published_once", "other_unchanged"]);
for (const record of records) console.log(JSON.stringify(record));
