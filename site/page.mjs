const repo = "https://github.com/Team-silvortex/leselang";
const pages = "https://team-silvortex.github.io/leselang/";
const file = path => repo + "/blob/main/" + path;

const icons = {
  arrow: "M4 12h16m-6-6 6 6-6 6",
  external: "M6 18 18 6m-11 0h11v11",
  play: "M6 4v16l14-8Z",
  copy: "M9 9h11v12H9zM5 15H3V3h11v2",
  globe: "M2 12h20M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20m0 0c5 5 5 15 0 20-5-5-5-15 0-20",
  doc: "M5 2h9l5 5v15H5ZM14 2v6h5M9 12h6m-6 4h4",
  book: "M12 6C8 4 5 4 2 5v14c3-1 6-1 10 1 4-2 7-2 10-1V5c-3-1-6-1-10 1Zm0 0v14",
  prompt: "m4 6 6 6-6 6m8 0h8",
};
const icon = name => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const logo = `<img src="./mark.svg" alt="" width="36" height="36">LeseLang`;

export function page(lang, version, script, css) {
  const zh = lang === "zh-CN";
  const t = (en, cn) => zh ? cn : en;
  const title = t("LeseLang · Let agents use a GUI like a CLI", "LeseLang · 让 Agent 像用命令行一样操作图形界面");
  const description = t(
    "An embeddable language for controlling apps through named operations. Run Lese in the browser and see what happens when a click loses its reply.",
    "LeseLang 是一门可嵌入应用的编程语言。在浏览器里运行 Lese，看看点击后丢了回执，应用里的记录会怎样变化。");
  const guide = file(t("docs/using-lese.md", "docs/using-lese.zh-CN.md"));
  const local = t("./zh.html", "./index.html");
  const pin = version.source_revision;
  return `<!doctype html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title>
  <meta name="theme-color" content="#060c13">
  <meta name="description" content="${description}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${pages}${t("", "zh.html")}">
  <meta property="og:image" content="${pages}social.png">
  <meta property="og:image:width" content="1280">
  <meta property="og:image:height" content="640">
  <meta property="og:image:alt" content="LeseLang · Let agents use a GUI like a CLI.">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="canonical" href="${pages}${t("", "zh.html")}">
  <link rel="alternate" hreflang="en" href="${pages}">
  <link rel="alternate" hreflang="zh-CN" href="${pages}zh.html">
  <link rel="icon" href="./mark.svg" type="image/svg+xml">
  <link rel="stylesheet" href="./${css}">
  <script type="module" src="./${script}"></script>
</head>
<body id="top">
  <a class="skip" href="#playground">${t("Skip to playground", "跳到试验台")}</a>
  <header class="wrap">
    <a class="brand" href="#top">${logo}</a>
    <nav aria-label="${t("Main", "主导航")}">
      <a href="#playground">${t("Playground", "在线试用")}</a>
      <a href="#start">${t("Get started", "快速上手")}</a>
      <a href="${file("packages/README.md")}">SDKs</a>
      <a href="${file("docs/README.md")}">${t("Docs", "文档")} ${icon("external")}</a>
    </nav>
    <div class="tools">
      <a class="language" href="${local}" lang="${t("zh-CN", "en")}" hreflang="${t("zh-CN", "en")}">${icon("globe")} ${t("中文", "English")}</a>
      <a class="github" href="${repo}">GitHub ${icon("external")}</a>
    </div>
  </header>
  <main>
    <section class="hero wrap" aria-labelledby="headline">
      <div class="copy">
        <a class="version mono" href="${file("docs/versioning.md")}"><span>v${version.project_version}</span> ${t("Embeddable language", "可嵌入的编程语言")} ${icon("external")}</a>
        <h1 id="headline">${t("Let agents use<br>a GUI <em>like a CLI.</em>", "让 Agent 像用命令行<br>一样<em>操作图形界面。</em>")}</h1>
        <p>${t("Your app declares what an agent can do. Lese lets it find a control by name, request an action and read back what changed.",
          "应用声明可用的操作，Agent 用 Lese 按名称找到控件，向宿主请求授权，再读回操作后的真实状态。")}</p>
        <div class="actions"><a class="button" href="#playground">${icon("play")} <span id="try-label">${t("View example", "查看示例")}</span></a>
          <a class="guide" href="${guide}">${icon("book")} ${t("Read the guide", "阅读使用指南")}</a></div>
      </div>
      <div class="sky" aria-hidden="true"><canvas width="800" height="660"></canvas></div>
    </section>
    <section class="wrap section" id="playground" aria-labelledby="try-title">
      <div class="kicker">${t("Playground", "在线试用")}</div>
      <div class="heading"><h2 id="try-title">${t("One button, three outcomes.", "一个按钮，三种结果。")}</h2>
        <span class="runtime mono">Rust VM / WebAssembly</span></div>
      <p class="intro">${t("Ask Lese to mark a report as reviewed. Change the permission or lose the reply, then compare the result with a fresh read.", "让 Lese 把一份报告标为已核对。换个权限，或让回执中途丢失，再用一个新的只读会话检查结果。")}</p>
      <div id="lab" data-state="idle" hidden>
        <div class="control">
          <fieldset id="scenarios">
            <legend>${t("Choose a scenario", "选择场景")}</legend>
            <div class="options">
              ${[["grant", "Allow once", "授权一次"], ["read", "Read only", "只读"], ["lost", "Lost reply", "回执丢失"]].map(([id, en, cn]) =>
                `<label><input type="radio" name="case" value="${id}" ${id === "grant" ? "checked" : ""}><span>${t(en, cn)}</span></label>`).join("")}
            </div>
          </fieldset>
          <div class="report">
            <span class="paper">${icon("doc")}</span>
            <div><b>${t("Report 07", "报告 07")}</b><small>${t("Review status", "核对状态")}</small></div>
            <span id="status">${t("Pending", "待核对")}</span>
          </div>
          <p id="scenario"></p>
          <button class="button" id="run" type="button">${icon("play")} <span>${t("Run example", "运行示例")}</span></button>
          <small>${t("Each run uses a fresh report in this tab.", "每次运行都在当前标签页新建一份示例报告。")}</small>
        </div>
        <div class="evidence">
          <div class="bar"><span>${icon("prompt")} ${t("Execution result", "执行结果")}</span><span class="mono" id="phase"></span></div>
          <dl>${[["receipt", "Click reply", "点击回执"], ["writes", "Writes", "实际写入次数"], ["observed", "Readback", "独立读回"], ["verified", "Verified", "验证通过"]].map(([id, en, cn]) =>
            `<div><dt>${t(en, cn)}</dt><dd id="${id}">—</dd></div>`).join("")}</dl>
          <p role="status" id="summary"></p>
        </div>
      </div>
      <details id="trace" hidden>
        <summary>${t("Inspect the generated Lese programs and host replies", "查看生成的 Lese 程序和宿主回复")}</summary>
        <div class="trace-grid">
          ${[["action", "Action", "请求操作"], ["read", "Independent read", "独立读回"]].map(([id, en, cn]) =>
            `<div><h3>${t(en, cn)}</h3><pre tabindex="0"><code id="${id}-source"></code></pre><ol id="${id}-events"></ol></div>`).join("")}
        </div>
      </details>
      <div id="fallback">
        <p>${t("Live execution requires JavaScript and WebAssembly JSPI. These are reference results from the sample.",
        "实时运行需要 JavaScript 和 WebAssembly JSPI 支持。下表列出示例的参考结果。")}</p>
        <table><thead><tr><th>${t("Click reply", "点击回执")}</th><th>${t("Writes", "写入")}</th><th>${t("Readback", "读回")}</th><th>${t("Verified", "验证通过")}</th></tr></thead>
        <tbody><tr><td>ok</td><td>1</td><td>done</td><td>${t("Yes","是")}</td></tr>
        <tr><td>rejected</td><td>0</td><td>pending</td><td>${t("No","否")}</td></tr>
        <tr><td>uncertain</td><td>1</td><td>done</td><td>${t("No","否")}</td></tr></tbody></table>
      </div>
      <div class="links"><a href="${file("docs/node-agent-host.md#first-gui-workflow")}">${t("Run with Node.js", "改用 Node.js 运行")} ${icon("external")}</a>
        <a href="${file("site/demo.mjs")}">${t("View host code", "查看宿主源码")} ${icon("external")}</a></div>
    </section>
    <section class="wrap section start" id="start" aria-labelledby="start-title">
      <div>
        <div class="kicker">${t("Get started", "快速上手")}</div>
        <h2 id="start-title">${t("Two calls. One grant.", "授权一次，调用两次。")}</h2>
        <p>${t("With Rust installed, run a Lese program that prints twice. Remove <code>--allow stdio</code> and the host refuses it before the first line.",
        "安装 Rust 后，试试这个打印两次的 Lese 程序。去掉 <code>--allow stdio</code>，宿主会在第一行输出前拒绝执行。")}</p>
        <a class="link" href="${file("examples/two_effects.lese")}">two_effects.lese ${icon("external")}</a>
      </div>
      <div class="terminal">
        <div class="bar"><span>${icon("prompt")} Shell</span>
          <button id="copy" type="button" hidden>${icon("copy")} <span>${t("Copy", "复制")}</span></button></div>
        <pre tabindex="0"><code id="commands">git clone https://github.com/Team-silvortex/leselang.git
cd leselang
cargo run --locked -p leselang-vm --bin leselang -- \\
  run examples/two_effects.lese --allow stdio</code></pre>
        <pre class="output"><samp>first
second</samp></pre>
      </div>
    </section>
    <section class="wrap section sdk" id="hosts" aria-labelledby="host-title">
      <div class="kicker">${t("Host SDKs", "宿主 SDK")}</div>
      <h2 id="host-title">${t("Bring Lese into your app.", "把 Lese 接入你的应用。")}</h2>
      <div class="rows">
        ${[
          ["Rust", "Embed the compiler and VM in your process.", "在应用进程内嵌入编译器和 VM。", "docs/embedding.md"],
          ["JavaScript / TypeScript", "Register GUI controls or run in a browser with Wasm.", "注册 GUI 控件，或用 Wasm 在浏览器中运行。", "docs/javascript-sdk.md"],
          ["C# · Python · C / C++", "Try typed host operations with the native worker.", "用原生 worker 尝试带类型的宿主操作。", "packages/README.md"],
        ].map(([label, en, cn, path]) => `<a href="${file(path)}"><strong>${label}</strong><span>${t(en, cn)}</span>${icon("arrow")}</a>`).join("")}
      </div>
    </section>
  </main>
  <footer class="wrap"><a class="brand" href="#top">${logo}</a>
    <a href="${repo}/commit/${pin}">${t("Source", "源码")} <code>${pin.slice(0, 7)}</code></a>
    <a href="${file("LICENSE")}">MIT</a>
    <a href="${repo}/issues">${t("Feedback", "反馈")}</a>
    <a href="${repo}">GitHub ${icon("external")}</a>
  </footer>
</body>
</html>
`;
}
