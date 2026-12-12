import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

function restore(line) {
  const row = JSON.parse(line);
  const deltas = row.poll_2_delta_ns;
  assert.ok(Array.isArray(deltas) && deltas.length > 0 && deltas.length === row.sessions
    && !Object.hasOwn(row, "poll_2_offset_ns"), "expected one poll_2_delta_ns value per session");
  let offset = 0;
  row.poll_2_delta_ns = deltas.map(delta => {
    assert.ok(Number.isSafeInteger(delta) && delta >= 0 && Number.isSafeInteger(offset + delta),
      "invalid poll_2_delta_ns interval");
    offset += delta;
    return offset;
  });
  // Keep the field in its original position for the recorded byte digest.
  const fields = Object.entries(row).map(([key, value]) =>
    [key === "poll_2_delta_ns" ? "poll_2_offset_ns" : key, value]);
  return JSON.stringify(Object.fromEntries(fields)) + "\n";
}

export function decodeArchive(archive, expectedSha256) {
  const text = brotliDecompressSync(archive, { maxOutputLength: 12 * 1024 * 1024 }).toString();
  const raw = text.trimEnd().split("\n").map(restore).join("");
  assert.equal(createHash("sha256").update(raw).digest("hex"), expectedSha256,
    "restored samples do not match the recorded SHA-256");
  return raw;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2];
  const suffix = "samples.delta-v1.ndjson.br";
  assert.ok(process.argv.length === 3 && file.endsWith(suffix),
    "Usage: node benchmarks/poll-tail-archive.mjs PATH/[*-]samples.delta-v1.ndjson.br");
  const summary = JSON.parse(readFileSync(file.slice(0, -suffix.length) + "summary.json"));
  process.stdout.write(decodeArchive(readFileSync(file), summary.samples_sha256));
}
