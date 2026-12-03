// Time the Node carrier's compiled envelope decoder using complete UTF-8 frames.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

if (process.argv[2] === "--compare") {
  const { comparePairs } = await import("./paired-binaries.mjs");
  await comparePairs({
    suite: "node-worker-decode", modes: ["gui_request", "escaped_report"],
    paths: process.argv.slice(3), configuration: { pairs: 32, warmup_frames: 2048, frames: 4096 },
    command: file => [process.execPath, fileURLToPath(import.meta.url), file],
    args: pair => pair % 2 ? ["--report-first"] : [],
    units(sample) {
      const request = sample.mode === "gui_request";
      assert.equal(sample.frame_bytes, request ? 373 : 594);
      assert.equal(sample.checksum, request ? 90112 : 2322432);
      assert.equal(sample.frames, 4096);
      return sample.frames;
    },
  });
  process.exit(0);
}
const [modulePath, order, ...extra] = process.argv.slice(2);
assert.ok(modulePath && (!order || order === "--report-first") && extra.length === 0,
  "Usage: node benchmarks/node-worker-decode.mjs WORKER_PROTOCOL_JS [--report-first]");
const { decodeWorkerJson } = await import(pathToFileURL(resolve(modulePath)).href);

const request = {
  agent_worker_version: 3,
  challenge: "0123456789abcdef".repeat(4),
  kind: "request",
  request: {
    arguments: { expected_revision: 4, target: { generation: 1, name: "draft" }, text: "Updated title" },
    budget_ms: 5000, epoch: "open_1", operation: "gui.set_text", request_id: 8,
    session: "publish_1", transport_version: 1, window: "editor",
  },
};
const draft = {
  clicks: 0, editable: true, enabled: true, identifier: "draft",
  role: "text_field", title: "Draft", value: "",
};
const report = {
  agent_worker_version: 3, kind: "report",
  report_json: JSON.stringify({
    effects: 5, fuel_remaining: 9725, kind: "javascript_task_run",
    objects_after: [{ ...draft, value: '保存 "A"\n路径\\draft\t✓ 😀' }],
    objects_before: [draft], profile: "javascript.registered",
    result: { type: "boolean", value: true }, schema_version: 1,
  }),
};

const workloads = [
  { mode: "gui_request", frame: request,
    sample: ({ request }) => request.request_id + request.arguments.target.generation + request.arguments.text.length },
  { mode: "escaped_report", frame: report,
    sample: message => message.report_json.length + message.report_json.charCodeAt(0) },
];
if (order) workloads.reverse();

const frames = 4096;
for (const { mode, frame, sample } of workloads) {
  // The stdout reader includes the terminating LF in the frame it passes on.
  const bytes = Buffer.from(JSON.stringify(frame) + "\n");
  const decode = () => decodeWorkerJson(bytes, 3);
  const checkFrame = () => assert.deepEqual(JSON.parse(JSON.stringify(decode())), frame);
  checkFrame();
  for (let i = 0; i < 2048; i++) decode();
  let checksum = 0;
  const start = process.hrtime.bigint();
  for (let i = 0; i < frames; i++) checksum += sample(decode());
  const elapsed_ns = Number(process.hrtime.bigint() - start);
  assert.equal(checksum, frames * sample(frame));
  checkFrame();
  console.log(JSON.stringify({ mode, elapsed_ns, frames, frame_bytes: bytes.length, checksum }));
}
