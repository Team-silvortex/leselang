// Render the same pulsar at link-preview and README sizes. Nothing from the
// machine's browser profile or the network is used to create the artwork.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchChrome } from "../consumer/javascript/browser/chrome-test.mjs";
import { drawPulsar } from "./sky.mjs";

const root = new URL("../", import.meta.url);
const mark = await readFile(new URL("docs/brand/mark.svg", root), "utf8");
const profile = await mkdtemp(join(tmpdir(), "lese-art-"));
const browser = launchChrome(profile);

async function render(send, filename, { cover = false, zh = false } = {}) {
  const width = cover ? 1600 : 1280;
  const height = cover ? 400 : 640;
  const html = `<!doctype html><html lang="${zh ? "zh-CN" : "en"}">
  <meta charset="utf-8">
  <style>
    body { margin: 0; background: #060c13; color: #f2f7fb; font-family: -apple-system, "Segoe UI", Arial, sans-serif; }
    canvas { position:absolute; width: 766px; right: -51px; top: 4px; }
    main { position: absolute; left: 87px; top: 117px; }
    b { display:flex; align-items: center; gap: 15px; font-size: 37px; letter-spacing: -.04em; }
    svg { width: 56px; margin-top: -5px; }
    h1 { margin: 62px 0 45px; font-size: 76px; line-height: 1.09; letter-spacing: -.037em; }
    span { color:#29e4bd; }
    div { color:#acc2d4; font: 21px ui-monospace, monospace; }
    .cover canvas { top: -126px; width: 792px; right: -55px; }
    .cover svg { width: 172px; }
    .cover main { inset: 0 0 0 99px; display: flex; align-items: center; gap: 62px; }
    .cover h1 { font-size: 92px; margin: 0; }
    .cover:lang(zh-CN) h1 { font-size: 73px; line-height: 1.24; }
  </style>
  <body class="${cover ? "cover" : ""}"><canvas></canvas>
  <main>
    <b>${mark}${cover ? "" : "LeseLang"}</b>
    <h1>${zh ? "让 Agent 像用命令行<br>一样<span>操作图形界面。</span>" : "Let agents use<br>a GUI <span>like a CLI.</span>"}</h1>
    ${cover ? "" : "<div>poll → authorize → dispatch → accept</div>"}
  </main>
  </body></html>`;
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  const { frameTree } = await send("Page.getFrameTree");
  await send("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
  const result = await send("Runtime.evaluate", {
    expression: `(${drawPulsar})(document.querySelector('canvas')); document.fonts.ready`, awaitPromise: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
  const { data } = await send("Page.captureScreenshot", cover ? { format: "webp", quality: 94 } : { format: "png" });
  await writeFile(new URL(filename, root), Buffer.from(data, "base64"));
}

try {
  const { targetId } = await browser.command("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.command("Target.attachToTarget", { targetId, flatten: true });
  const send = (method, args) => browser.command(method, args, sessionId);
  await render(send, "target/lese-site/social.png");
  if (process.argv.includes("--covers")) {
    await mkdir(new URL("target/lese-art/", root), { recursive: true });
    await render(send, "target/lese-art/cover.webp", { cover: true });
    await render(send, "target/lese-art/cover.zh-CN.webp", { cover: true, zh: true });
  }
} finally {
  await browser.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 4 });
}
