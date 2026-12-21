# LeseLang developer site

[English](https://team-silvortex.github.io/leselang/) · [简体中文](https://team-silvortex.github.io/leselang/zh.html)

The playground runs the registered Rust compiler and VM in the browser.
It uses the [same review button](../consumer/javascript/agent/review-board.mjs)
as the [Node walkthrough](../docs/node-agent-host.md#first-gui-workflow).
The SDK generates a program for the chosen scenario. A second host opens
a read-only binding to the same record to verify its state. Only the demo
record in this tab can change. Reloading the page discards it.

The VM loads on the first run. Browsers without WebAssembly JS Promise
Integration see a labeled reference table. No model account, worker
process, external font or analytics service is involved.

## Build and verify

Use the pinned Rust toolchain, Node 24.6 and Chrome with JSPI support.
Set `CHROME_BIN` to the executable if needed. Run from the repository root.

```sh
rustup target add --toolchain 1.98.0 wasm32-unknown-unknown
cargo fetch --manifest-path hosts/wasm/Cargo.toml --locked
npm ci --prefix packages/javascript --ignore-scripts
npm ci --prefix consumer/javascript --ignore-scripts
npm ci --prefix consumer/javascript/browser/offline --ignore-scripts
sh scripts/check.sh site
```

The command builds the SDK and Wasm, renders the sharing card, checks
the deployment file list and exercises both languages in an isolated
Chrome profile. It tests the repository subpath on a loopback server.
To inspect the result yourself, run the following command and open
[the local preview](http://127.0.0.1:8010/).

```sh
python3 -m http.server 8010 --bind 127.0.0.1 --directory target/lese-site
```

The [page template](page.mjs) reads the [project version](../project/version.json).
For changes to the [pulsar](sky.mjs), run `node site/artwork.mjs --covers`
after building and inspect the two WebP files in `target/lese-art/`
before copying them to `docs/brand/`. Use a system with Chinese fonts.

## Publish a checked build

The [Pages workflow](../.github/workflows/pages.yml) checks relevant pull
requests with read access. To publish an accepted change, run the workflow
manually on `main`. Only the deploy job receives Pages write access.
It publishes the checked contents of `target/lese-site/`. The workflow
does not create a release or publish packages.

```sh
gh workflow run pages.yml --ref main
```

After the deployment completes, run `node site/acceptance.mjs --live`
to check the two public URLs with a fresh browser profile.
