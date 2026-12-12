import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brotliCompressSync } from "node:zlib";
import { decodeArchive } from "./poll-tail-archive.mjs";
import { summarizeTails } from "./poll-tail-stats.mjs";

const root = new URL("baselines/2026-12-07-macos-arm64/", import.meta.url);
const runs = { "poll-tail-calls": ["", "repeat-", "aa-"], "short-grant-tails": ["", "repeat-"] };
const decoder = fileURLToPath(new URL("./poll-tail-archive.mjs", import.meta.url));
const digest = raw => createHash("sha256").update(raw).digest("hex");

test("the five per-call archives together fit in 5 MiB without duplicate raw samples", () => {
  let bytes = 0;
  for (const [suite, prefixes] of Object.entries(runs)) {
    const dir = new URL(suite + "/", root);
    const files = readdirSync(dir).filter(name => name.includes("samples."));
    assert.equal(files.length, prefixes.length);
    for (const name of files) bytes += statSync(new URL(name, dir)).size;
  }
  assert.ok(bytes <= 5 * 1024 * 1024, `archived per-call samples occupy ${bytes} bytes`);
});

for (const [suite, prefixes] of Object.entries(runs)) {
  for (const prefix of prefixes) {
    const base = new URL(suite + "/" + prefix, root);
    test(`${suite}/${prefix}samples restores the exact NDJSON and tail statistics offline`, () => {
      const file = fileURLToPath(base) + "samples.delta-v1.ndjson.br";
      const summary = JSON.parse(readFileSync(fileURLToPath(base) + "summary.json"));
      const raw = execFileSync(process.execPath, [decoder, file], { maxBuffer: 12 * 1024 * 1024 });
      assert.equal(digest(raw), summary.samples_sha256);
      const rows = raw.toString().trimEnd().split("\n").map(line => JSON.parse(line));
      assert.equal(rows.length, 128);
      assert.deepEqual(summarizeTails(rows), summary.sample_analysis);
    });
  }
}

test("decoding resets the offset for each batch and refuses a mismatched digest", () => {
  const packed = brotliCompressSync('{"sessions":2,"poll_2_delta_ns":[7,3]}\n'.repeat(2));
  const raw = '{"sessions":2,"poll_2_offset_ns":[7,10]}\n'.repeat(2);
  assert.equal(decodeArchive(packed, digest(raw)), raw);
  assert.throws(() => decodeArchive(packed, digest(raw.trimEnd())), /SHA-256/);
});

test("corrupt or ambiguous poll offsets are rejected before returning samples", () => {
  for (const fields of [
    { poll_2_delta_ns: [9, -1] },
    { poll_2_delta_ns: [0, 1.1] },
    { poll_2_delta_ns: [Number.MAX_SAFE_INTEGER, 1] },
    { poll_2_delta_ns: [1] },
    { poll_2_delta_ns: [1, 2], poll_2_offset_ns: [1, 3] },
  ]) {
    const packed = brotliCompressSync(JSON.stringify({ sessions: 2, ...fields }) + "\n");
    assert.throws(() => decodeArchive(packed, digest("")), /poll_2_delta_ns/);
  }
  assert.throws(() => decodeArchive(Buffer.from([1]), digest("")));
});
