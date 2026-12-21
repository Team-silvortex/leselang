<div align="center">

<a href="https://team-silvortex.github.io/leselang/zh.html"><img src="docs/brand/cover.zh-CN.webp" width="100%" alt="让 Agent 像用命令行一样操作图形界面。"></a>

# LeseLang

**项目版本 0.5.0** · [源码提交 `dea5b4e`](https://github.com/Team-silvortex/leselang/commit/dea5b4e52addb7aa17a43eb6b439f91d85c13aae) [![CI](https://github.com/Team-silvortex/leselang/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Team-silvortex/leselang/actions/workflows/ci.yml)

[**在线试用 ↗**](https://team-silvortex.github.io/leselang/zh.html#playground) · [CLI](#快速上手) · [指南](docs/using-lese.zh-CN.md) · [SDK](packages/README.md) · [文档](docs/README.md) · [English](README.md)

</div>

LeseLang 是一门可嵌入图形应用和命令行工具的类型化语言。应用声明可用的操作，Agent 从目录中选择任务、提供参数。每次调用都由应用授权，执行后再读回实际变化。

## 一个按钮，三种结果

> 这份报告我已经核对过了。帮我标成「已核对」，告诉我改了什么。

[在线试一试](https://team-silvortex.github.io/leselang/zh.html#playground)，每次都会从一份待核对的报告开始。浏览器支持 WebAssembly JSPI 时，[宿主](site/demo.mjs)会在当前标签页运行 Rust VM。其他浏览器会显示参考结果。

| 点击 | 读回 | 验证 |
| --- | --- | --- |
| 授权一次<br>`ok` | 写入 1 次<br>`done` | 通过 |
| 只读<br>`rejected` | 写入 0 次<br>`pending` | 未通过 |
| 回执丢失<br>`uncertain` | 写入 1 次<br>`done` | 未通过 |

**点击生效了，回执却丢了，怎么办？** Agent 可以告诉你报告当前是「已核对」状态，但无法确认是这次请求改的。再点一次就可能重复写入。

[第一段程序](fixtures/host-semantics/tauri-board-complete-review.lese)带着刚观察到的修订号请求点击按钮。随后，宿主开一个新的只读会话，运行[下面这段程序](fixtures/host-semantics/tauri-board-read-review.lese)读回按钮状态。

```lese
fn main() = bind(
  task_object: gui.find(
    name: "review"),
  body: bind(
    task_state: gui.observe(
      target: task_object),
    body: field(value: task_state,
      name: "value")))
```

<details>
<summary><strong>用 Node.js 和 Rust VM 跑一遍这三种情况</strong></summary>

按[准备步骤](docs/node-agent-host.md#build-and-run)配置 Node.js 24，构建 JavaScript SDK 和 worker。在仓库根目录分别运行下面三条[示例命令](docs/node-agent-host.md#first-gui-workflow)。每次都会新建一个内存中的按钮，无需模型账号或桌面权限。

```sh
node consumer/javascript/first-gui.mjs
node consumer/javascript/first-gui.mjs --allow-review
node consumer/javascript/first-gui.mjs --allow-review --fail-after-commit
```

第一、三次预期退出码为 1。比较输出里的 `click.status`、`readback.value`、`application.completions` 和 `verified`。如果点击成功后有人又重新打开了任务，该怎么报告？[Lese 的正确打开方式](docs/using-lese.zh-CN.md)里还有这个例子。

</details>

## 快速上手

试用语言本身只需要 Rust。安装 [rustup](https://rustup.rs/)，克隆仓库，在根目录运行以下命令。仓库已固定 Rust 1.98.0。

```sh
cargo fetch --locked
cargo build -p leselang-vm --bin leselang --locked --offline --profile lean --target-dir target
target/lean/leselang run examples/arithmetic.lese
target/lean/leselang run examples/two_effects.lese --allow stdio
```

[算术示例](examples/arithmetic.lese)返回 `42`。[第二个程序](examples/two_effects.lese)依次打印 `first` 和 `second`。去掉 `--allow stdio`，程序在第一次打印前就会被拒绝。保留授权并加上 `--trace-effects`，可以[查看每次调用的过程](docs/language.md#trace-host-effects)。

运行 `target/lean/leselang describe` 可以查看 CLI 的能力目录。上面的 `gui.*` 操作由核对按钮示例的宿主提供。每个宿主都能声明自己的[操作目录](docs/host-discovery.md)和[任务语义与验证条件](docs/host-semantics.md)。

## 把 Lese 接入应用

| 想做什么 | 从这里开始 |
| --- | --- |
| 编写 Lese 程序 | [语言与 CLI](docs/language.md) · [示例、运行方式与预期输出](examples/README.md) |
| 在 Rust 进程内运行 | [嵌入指南](docs/embedding.md) · [两次 Effect 的计数器](crates/leselang-vm/examples/embedded_counter.rs) |
| 接入 JavaScript 或 TypeScript | [JS SDK](docs/javascript-sdk.md) · [注册控件](docs/registered-tasks.md) · [声明业务操作](docs/application-operations.md) |
| 让 Agent 直接调用预设任务 | [从 Rust 或 TypeScript 源码生成绑定和任务目录](docs/operation-interface.md) |
| 接入其他语言 | [C#](docs/dotnet-host.md) · [Python](packages/python/README.md) · [C11 与 C++17](packages/native/README.md) |
| 让 Agent 串起工作流 | [离线 Agent](docs/agent-workflow.md) · [应用内对话入口](docs/agent-entry.md) · [逐步验证](docs/agent-workflows.md) |
| 实现新的语言绑定 | [各语言 SDK](packages/README.md) · [标量操作协议](docs/operations-host-protocol.md) · [GUI 对象协议](docs/host-protocol.md) |

### 谁决定下一步

Agent 决定请求哪个操作、何时停止。每次请求宿主执行操作，称为一次 **Effect**。VM 在这里暂停，由宿主显式驱动。

**`poll` → `authorize` → `dispatch` → `accept`**

宿主检查当前权限、执行操作并交回结果。只有匹配的回复通过校验，VM 才能在下一次轮询时继续。宿主负责调度和恢复。Lese 不会自动重试写入，取消也不会撤回已经提交的更改。Fuel 限制 VM 的执行量，原生回调仍需宿主信任。[安全边界](SECURITY.md) · [会话日志](docs/session-logging.md) · [长任务跟踪](docs/guarded-jobs.md)

### 在真实界面上试试

- **浏览器**　用 Wasm 离线运行编译器和 VM。[先叫号，再把号码存入草稿](consumer/javascript/browser/README.md#call-a-ticket-and-save-it-in-the-other-page)。如果显示屏没更新，工作流会在写草稿前停下。也可以[把两个页面分别放在独立授权的标签页里](consumer/javascript/browser/README.md#run-the-workflow-in-independent-tabs)。
- **桌面应用**　通过 [AppKit](docs/appkit-host.md) 操作 macOS 原生控件，或用 [Tauri](hosts/tauri/README.md) 在 WebView 中接入 TypeScript 应用。[任务看板](docs/taskboard-host.md)展示了如何让同一个 Agent 适配另一套控件。
- **跨进程操作**　[macOS 辅助功能宿主](docs/macos-ax-host.md)只在选定的应用和窗口内操作。观察得到的是快照，外部应用可能在观察与执行之间改变状态。[已验证的场景](docs/acceptance/README.md)

## 反馈

使用问题和缺陷请发到 [GitHub Issues](https://github.com/Team-silvortex/leselang/issues)，附上源码提交号、运行平台和最小复现示例。安全问题请按 [SECURITY.md](SECURITY.md) 处理，避免公开敏感细节。

## 版本与开发

[升级至 0.5.0](docs/versioning.md#upgrade-from-049-to-050) · [已登记的源码版本](docs/versioning.md) · [协议对照](docs/protocol-map.md) · [0.6.0 路线图](docs/roadmap-0.6.0.md)

[0.5.0 候选版](docs/acceptance/README.md#2026-12-20--leselang-050-release-candidate)减少了通过本地套接字发送 Effect 时的开销。Node 默认仍为每个任务启动独立进程。同一个端点连续执行标量任务时，可以选择[复用进程](docs/operations-host-protocol.md#sequential-workers)，v2 还可以复用上一次编译的程序。

在[跨应用恢复示例](docs/host-delegation.md#recover-after-all-participants-exit)里，Rust 执行方可能在调用方读到第一条回复前就已退出。启动器现在能保留已发出的启动错误。迟到的就绪消息无法注册已经退出的执行方，新读取方也需要独立授权才能核对结果。

[同一个离线 Agent](docs/operation-interface.md#compare-two-inventory-hosts) 分别调用 TypeScript 和 Rust 应用的库存任务，14 组对照中，两端的返回值和实际写入一致。[自动生成的审核任务](docs/operation-interface.md#bind-a-review-task-to-one-visit)还演示了用户离开又回来时，怎样防止旧请求写入或误收迟到回执。

接入时请按[登记的源码版本](project/version.json)固定提交，并核对[从 0.4.9 升级的说明](docs/versioning.md#upgrade-from-049-to-050)。目前参考编译器和 VM 由 Rust 实现，Nuis 是目前规划中唯一的原生宿主。[项目进度](STATUS.md) · [架构](docs/architecture.md) · [性能基准](benchmarks/README.md) · [仓库结构](README.md#repository-map) · [参与贡献](CONTRIBUTING.md) · [MIT 许可](LICENSE)
