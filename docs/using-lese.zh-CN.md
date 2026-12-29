# Lese 的正确打开方式

[English](using-lese.md) · 适用于 [LeseLang 0.5.1](versioning.md#upgrade-from-050-to-051)

> 这份报告我已经核对过了。帮我标成「已核对」。如果已经标过，就别再操作。告诉我你改了什么、现在是什么状态。

这句话给了 Agent 一项很具体的工作。人已经核对了内容，Agent 只负责更新标记。如果一开始就读到「已核对」，**一次写入也不做，就是正确结果。**

Lese 让 Agent 像使用 CLI 工具一样使用图形应用。应用通过宿主接口描述可用的操作，Agent 读取目录、选择任务并提供参数。宿主把 LeseLang 程序连接到真实对象，在授权范围内执行并核实结果。人仍然可以在同一个界面里继续工作。

如果应用已经知道完成任务需要哪些步骤，可以在开发时就把它们声明好。0.5.1 支持[从 Rust 或 TypeScript 源码生成绑定和任务目录](operation-interface.md)。例如在 Node 端，Agent 只需调用 `agent.invoke("reserve_stock", { item: "备件" })`，宿主会依次预留库存、按票号读回余额，并独立核对账本。[Rust 宿主](../packages/rust/README.md)可以在进程内运行同一任务。需要临时组合步骤时，Agent 也可以[根据操作签名生成程序](application-operations.md)。

想先动手，可以直接[跑三条命令](#在本地试一次写入后失败)。准备接入自己的应用，先选一个能独立核实结果的动作。

## 先分清这次做了什么和现在是什么状态

表格前三行读到的都是 `done`，但 Agent 能向用户确认的事实不同。最后两行则说明，即使操作成功，当前状态也可能已经改变。

| 本次动作的证据 | 最新读回 | 可以告诉用户的话 |
| --- | --- | --- |
| 开始时已经完成，未发起写入 | `done` | 原来就已核对，我没有修改。 |
| 本次操作通过验证，完成次数增加一次 | `done` | 我更新了标记，刚刚确认报告显示「已核对」。 |
| 写入后回复丢失 | `done` | 现在显示已核对。我没有收到本次操作的确认，也没有重复提交。 |
| 本次操作通过验证，随后有人重新打开了任务 | `reopened` | 本次标记已生效，之后任务又被打开了。当前仍待处理。 |
| 本次操作通过验证，读回期间对象又发生变化 | 无可靠读数 | 本次标记已确认，当前状态还无法核实。 |

这五种结果都能在[核对任务的实测用例](node-agent-host.md#distinguish-an-action-receipt-from-the-current-state)中找到。**动作回执回答这一次发生了什么，重新观察回答现在是什么样。** 两者都值得保留。

## 应用开发者如何设计第一个动作

选一个用户今天就会做的任务。把下表里的「核对报告」换成自己的业务，先写清最后一行，再设计操作。

| 接入前要回答的问题 | 核对报告 |
| --- | --- |
| 用户允许改什么？ | 只改当前报告的核对标记，保留报告正文和备注。 |
| 如何认出同一个对象？ | 在当前项目和报告范围内定位 `review`，保留对象身份和观察到的修订号。 |
| 只读时能知道什么？ | 能读到当前状态、是否可操作和完成次数。应用也可以提供禁用原因。 |
| 什么时候可以写？ | 报告仍是原来那份，修订号未变，状态仍为 `pending`，当前授权允许操作。 |
| 拿什么证明做对了？ | 本次从 `pending` 变成 `done`，完成次数恰好增加一次。独立读回与应用模型一致，无关内容保持原样。 |

**复用应用已有的业务规则。** 手动按钮、菜单、CLI 和 Agent 可以调用同一个应用动作。让观察和提交共用判断条件，在真正写入的那一刻重新检查。比如用户开始编辑 `37 N`，即使 Agent 刚读到按钮可用，旧提交也应被拒绝，人的输入原样保留。[草稿保护范例](guarded-jobs.md#use-one-rule-for-the-button-the-observation-and-the-write)用 `draft_conflict`、`busy`、`stale_context` 说明原因。这些名称由应用定义。

**按任务选择接口。** 操作已有控件时，可注册对象，提供查找、观察和带修订号的动作。已有稳定业务命令时，可直接声明参数、返回类型和所需权限。例如提交任务后要拿到任务号，就让提交操作直接返回回执。同一次提交只走一个入口，避免点击按钮后又调用一次提交命令。

应用可以用[语义目录](host-semantics.md)说明任务、输入、步骤和验证条件。[核对任务的声明](../consumer/javascript/tests/registered-task.test.mjs)把只读的 `read_review` 和可写的 `complete_review` 分开。这样 Agent 可以先读，也可以在发现目标已达成时结束。目录描述能力，实际授权由宿主在运行时检查。

## Agent 如何完成一次请求

1. **明确范围。** 确认要操作的项目、对象和目标。用户只要求查看时，只申请读权限。多个对象都符合描述且无法区分时，先澄清。
2. **读取当前宿主的目录。** 检查操作签名和应用声明的验证条件。以 JS 宿主为例，worker 的 `--describe` 列出基础操作，应用的 `host.describe(signal)` 可以提供包含任务声明的目录。通过实际观察确认对象是否存在。缺少必要能力或无法理解语义版本时，说明缺口。
3. **先观察，再选择。** 对照目标决定是否写入。遇到正在编辑的草稿、忙碌的任务或已切换的项目，Agent 可以根据用户要求选择询问、等待、重新读取或停止。
4. **生成并检查程序。** 只用宿主实际提供的操作，把用户内容作为类型化参数传入。编译能检查类型和调用形式。提交时仍要检查实时授权、对象身份和修订号。
5. **用新观察核实结果。** 记录原请求和回执，核对同一对象的业务状态。后续步骤依赖某个值时，只传递已验证的值。证据不足时，说明哪些变化已确认、哪些仍未知。

这是核对任务的[只读程序](../fixtures/host-semantics/tauri-board-read-review.lese)。它在提供这些操作的 GUI 宿主中运行。

```lese
fn main() = bind(task_object: gui.find(name: "review"), body:
  bind(task_state: gui.observe(target: task_object), body:
    field(value: task_state, name: "value")))
```

[写入程序](../fixtures/host-semantics/tauri-board-complete-review.lese)还会核对控件身份和状态，把观察到的 `revision` 作为 `expected_revision` 交给 `gui.click`，再观察一次。对象被替换或项目已经切换时，放弃旧引用，重新确认目标。即使新页面上也有同名按钮，旧授权也不能直接沿用。

## 在本地试一次写入后失败

按[一次性构建说明](node-agent-host.md#build-and-run)准备 Node.js 24、仓库固定的 Rust 工具链、JS SDK 和 worker。然后从仓库根目录分别运行下面三条命令。每次都会创建一个全新的内存按钮，通过真实 Rust VM 执行已有程序，再用新的只读 worker 查状态。无需模型服务或桌面权限。

```sh
node consumer/javascript/first-gui.mjs
node consumer/javascript/first-gui.mjs --allow-review
node consumer/javascript/first-gui.mjs --allow-review --fail-after-commit
```

| 运行条件 | `click.status` | `readback.value` | `application.completions` | `verified` | 退出码 |
| --- | --- | --- | ---: | --- | ---: |
| 只读 | `rejected` | `pending` | 0 | `false` | 1 |
| 允许核对 | `ok` | `done` | 1 | `true` | 0 |
| 写入后处理函数报错 | `uncertain` | `done` | 1 | `false` | 1 |

第一条和第三条都按预期返回 1。第三条在报错前已经修改了应用。此时如果根据退出码自动再点一次，就可能重复写入。想看开头五种情况，可运行[读回与回执对照测试](node-agent-host.md#distinguish-an-action-receipt-from-the-current-state)。

## 从一次动作走到完整工作流

**把决定权留给使用者和 Agent。** 应用内对话框是一种方便的入口，命令面板、CLI 或现有工作流也可以发起任务。应用决定接入哪个规划器，Agent 选择如何完成目标。LeseLang 负责编译、执行和 Fuel 计量。宿主掌握对象、权限、事件循环和业务验证。

同一份草稿，用户说「只检查一下」和「确认无误就保存」，Agent 应当能作出不同选择。在 [JS 工作流的决策接口](agent-workflows.md#let-the-agent-choose-the-final-step)中，应用可以提供两个候选末步。Agent 在读到已验证的观察结果后选一个，也可以两个都不选。

每次程序请求宿主执行操作，都会产生一个 Effect。它经过 `poll → authorize → dispatch → accept`。VM 交出请求，宿主检查授权并执行，匹配的回复经校验后才能用于继续求值。宿主安排等待、超时和取消。已经生效的操作不会因会话取消或后续失败而自动撤销。

- **跨步骤传值。** 完成上面的构建后，运行 `npm run agent-demo --prefix consumer/javascript`。[离线发布工作流](node-agent-host.md#run-the-publication-agent)先读草稿，确认内容符合要求后才传给发布任务，再读取发布结果并检查应用状态。正常路径共 14 次 Effect。追加 `-- --fault-after-commit` 时，流程停在第二步，应用仍保留一次发布。这里使用预先声明的离线计划。需要自然语言时，可以接入[应用选择的 provider](agent-entry.md)。
- **离开又回来，旧请求仍然过期。** 宿主在读取前记下页面、对象 ID 和[本次意图的代次](node-agent-host.md#when-the-user-leaves-and-comes-back)。收到回复和实际写入时都要复核。即使回到了同一对象，旧检查也不能触发点击。已发生的写入仍需保留记录。读取大报告时，把 GUI 观察到的[快照 ID 传给分页器](guarded-jobs.md#pass-a-gui-snapshot-to-the-reader)，例如 `reader.read(signal, { snapshotId })`。离开时取消，过期时丢弃未完成的内容，不自动改读新报告。
- **跟踪长任务。** 提交前保存原请求键，提交一次后按回执只读跟踪。回复丢失时先按原键核对，暂时查不到也不能推断从未写入。重开窗口后重新授权。查到本次任务为 `failed`，应显示本次失败，避免把上一轮的结果展示为本轮成果。[回执与只读跟踪](guarded-jobs.md#keep-the-intent-and-the-receipt-distinct)
- **核对真正影响结果的字段。** 在一次[二维桁架对照试验](acceptance/agents.md#2026-12-12--workbench-truss-comparison)中，材料标签已选为 `210`，23 根杆件实际仍是 70 GPa。要回答「模型是否用了指定材料」，应检查保存版本中杆件的实际参数。该试验使用临时宿主和带本地 JS 改动的 Lese 0.3.0。

## 我改完了，剩下的交给助手

在[本地离线目录](../consumer/javascript/browser/README.md#discover-live-applications)里，直接修改编辑器中的标题。原来的交接会结束。你可以点「保存」，也可以选「交给助手保存并核对」。助手只能处理当前标题，不能把它改回去。

看已存标题和保存次数。如果副本已经吻合且收到确认，次数保持不变。上次保存仍未确认时，助手不会再提交。核对期间你仍能继续编辑，旧回复不能替新稿确认。[这项开发试验](host-directory.md#hand-back-only-the-remaining-work)只在本页保留草稿，刷新或关闭页面会清空内容。

## 接入自己的应用

可以把这句话填好，作为开发者和 Agent 共用的第一项验收标准。

> 仅当【前提】成立时，允许对【对象】执行【动作】。从【独立来源】核实【预期变化】并确认【应保留的内容】未变。如果回复丢失，用【原请求标识或其他可核对的证据】查证。无法确认时，停止依赖该结果的写入并报告已知事实。

带着这个答案选择[语言 SDK](../packages/README.md)、[注册式 GUI 任务](registered-tasks.md)或[应用操作接口](application-operations.md)。上线前至少试一次只读拒绝、一次正常执行、一次写入后失败，以及一次人在观察后修改目标。每次都同时检查 Agent 的说法和应用实际留下的变化。
