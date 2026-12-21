import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const browser = new URL("../", import.meta.url);
const target = new URL("../../../target/", browser);
const outputDirectory = new URL("browser-wasm/", target);
const wasm = await readFile(new URL("wasm32-unknown-unknown/release/leselang_registered_wasm.wasm", target));
const moduleTag = `<script id="lese-wasm-module" type="application/octet-stream">${wasm.toString("base64")}</script>`;
const moduleSlot = "<!--registered-wasm-->";
const policy = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; connect-src 'none'";

async function renderPage(directory, assets, contentPolicy = policy, entry = "app.mjs", markup = "index.html") {
  const [template, css, bundle] = await Promise.all([
    readFile(new URL(markup, directory), "utf8"),
    readFile(new URL("style.css", directory), "utf8"),
    build({
      entryPoints: [fileURLToPath(new URL(entry, directory))],
      platform: "browser", format: "esm", target: "es2022",
      bundle: true, minify: true, write: false, supported: { "inline-script": false },
    }),
  ]);

  // Development pages may resolve the SDK through an import map. The bundled
  // module already contains those imports, including the opt-in Wasm entry.
  let html = template.replace(/<script type="importmap">[^<]*<\/script>/, "");
  function replace(pattern, replacement) {
    if (!html.includes(pattern)) throw new Error(`${directory.pathname} is missing ${pattern}`);
    html = html.replace(pattern, () => replacement);
  }
  if (assets) replace("<html ", '<html data-default-runtime="wasm" ');
  replace('<meta charset="utf-8">', `<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="${contentPolicy}">`);
  replace('<link rel="stylesheet" href="./style.css">', `<style>${css}</style>`);
  replace('<script type="module" src="./app.mjs"></script>',
    `${assets}\n<script type="module">${bundle.outputFiles[0].text}</script>`);
  return html;
}

async function writeArtifact(filename, html) {
  const artifact = new URL(filename, outputDirectory);
  const temporary = new URL(`${filename}-${randomUUID()}.tmp`, outputDirectory);
  try {
    await writeFile(temporary, html, { flag: "wx" });
    await rename(temporary, artifact);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log(`${fileURLToPath(artifact)} (${Buffer.byteLength(html)} bytes)`);
}

await mkdir(outputDirectory, { recursive: true });
// Reuse the actual standalone application documents. Keep the Rust binary
// only once in the composite file and insert it into each sandbox on startup.
const assets = [moduleTag];
for (const [name, directory] of [["draft", browser], ["queue", new URL("queue/", browser)]]) {
  const template = await renderPage(directory, moduleSlot);
  await writeArtifact(name + ".html", template.replace(moduleSlot, () => moduleTag));
  const encoded = Buffer.from(template, "utf8").toString("base64");
  assets.push(`<script id="${name}-template" type="application/octet-stream">${encoded}</script>`);
}
const workflow = await renderPage(new URL("workflow/", browser), assets.join("\n"), policy + "; frame-src about:");
await writeArtifact("workflow.html", workflow);
// The tab launcher contains only the coordinator. Each sibling application
// opens as its own top-level document and contains its own Rust runtime.
await writeArtifact("tab-workflow.html", await renderPage(new URL("tabs/", browser), ""));
// Only the Chromium acceptance fixture loads the separate decision harness over the draft markup.
await writeArtifact("draft-decision.acceptance.html", await renderPage(browser, moduleTag, policy, "draft-decision-page.mjs"));
// The native queue bridge serves this separate template once over loopback.
// All standalone files keep connect-src 'none'.
const pairedPolicy = policy.replace("connect-src 'none'", "connect-src 'self'");
await writeArtifact("native-draft.html", await renderPage(browser, "<!--native-pair-->" + moduleTag, pairedPolicy, "native/draft.mts"));

// The directory embeds one reusable document template. Each instance has
// its own opaque origin, port, controls and Wasm execution host.
const directory = new URL("directory/", browser);
const participant = await renderPage(new URL("view/", directory), moduleSlot);
const encoded = Buffer.from(participant, "utf8").toString("base64");
const directoryAssets = moduleTag + `<script id="participant-template" type="application/octet-stream">${encoded}</script>`;
await writeArtifact("directory.html", await renderPage(directory, directoryAssets, policy + "; frame-src about:"));
// Only the enclosing invitation can reach its own loopback origin. Reuse the
// exact offline editor document and its stricter policy inside the sandbox.
const pair = await renderPage(directory, "<!--native-pair-->" + directoryAssets,
  pairedPolicy + "; frame-src about:", "pair.mjs", "pair.html");
await writeArtifact("directory-pair.html", pair);
const controlled = await renderPage(new URL("view/", directory), moduleSlot, policy, "controlled.mjs");
await writeArtifact("directory-pair.acceptance.html", pair.replace(encoded, () => Buffer.from(controlled).toString("base64")));
