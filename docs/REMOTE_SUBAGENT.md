# 远端子代理（Remote subagents）

本地 DSH 会话里的模型，可以通过一个工具把**一次性的自包含任务**交给远端主机上已登录的 Claude Code / Codex / Pi 执行。任务结束时，结果以 DSH 原生的子代理完成通知回到父会话。远端子代理是插件自己的功能，与 DSH 自带的执行主机（[docs/EXEC_HOST.md](./EXEC_HOST.md)）无关。

## 是什么、不是什么

- **是**：本地 DSH 模型发起的委派。工具调用 → 远端新建一个 ACP 会话 → 远端 Agent 执行 → 最后一条非空文本回答以 DSH 原生完成通知回到父会话。
- **不是**：插件的远端会话（用户自己开的那种）；不是本地子会话。不能打开看过程、不能追问、不能恢复，也不是「另一个模型」的选择器。
- **有代价**：每次委派都新建一个远端 Agent 进程和一条 SSH/ACP 传输（独立 token 费用、内存和启动时间）；父会话只拿到最终文本。不写入插件的 `sessions.json` 或 journal，不发 SSH `/prepare`，也不创建持久会话。

## 入口与工具

模型看到的三个工具由 DSH 的 `@deepseek-ai/dsh-tool-subagent` 挂载；每个工具绑定一个插件注册的 `ctx.subagents` 外部提供方：

| 工具 | 提供方 | 远端 Agent | 默认权限 |
|---|---|---|---|
| `remote_claude` | `remote-ssh-claude` | Claude Code | `bypass`（完全权限） |
| `remote_codex` | `remote-ssh-codex` | Codex | `bypass`（完全权限） |
| `remote_pi` | `remote-ssh-pi` | Pi | 只有 Pi 自身的策略（不设置 ACP 模式） |

三个提供方都声明 `capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false }` 与 `inheritsParentContext: false`，不声明 `continuable`。`cordis.patch.yml` 为每个提供方加一行 `dsh-tool-subagent`，配置 `provider`、`toolName` 和 `maxDepth: provider-managed`（提供方没有 `depthLimit` 能力时这一项是挂载必须的）。开关关闭时提供方注销，对应工具随之从模型工具清单消失。

工具参数是 DSH 固定的 `description`、`prompt`、可选 `name`；不能指定主机、目录、模型或权限。模型看到的工具描述是 DSH 固定的英文（`Delegate a self-contained task to a subagent…`），不会说「远端」；模型只从工具名 `remote_claude` / `remote_codex` / `remote_pi` 知道这是远端的 Agent。

## 设置

**设置 → 远程 SSH →「远端子代理」**：

- 每个 Agent 一个开关，**默认全开**。开关即注册/注销提供方。
- **默认远端工作区**：列出已注册的远端工作区。`request.cwd` 位于某个已注册远端工作区的镜像目录下时优先使用该工作区（最长镜像前缀，后缀拼到远端目录）；否则用这里的默认工作区；两者都没有 → 启动错误。模型不能指定目标。
- **权限**：Claude Code / Codex 可选 `bypass`（默认，完全权限）、`acceptEdits`（接受文件修改）、`plan`（只读）。从其他权限切换到 `bypass` 时设置页弹出确认（勾选确认后才保存；Host 的 `saveRemoteSubagents` 同样要求 `confirmBypass: true`）。Pi 只有它自身的策略，说明文字照实写。
- **数字**：最长等待（分钟，0 = 不限，默认 0）、结果上限（KiB，0 = 不限，默认 0）、并发上限（0 = 不限，默认 0）、启动超时（秒，默认 90，至少 1）。数字必须是整数；前三项与并发不小于 0。

旧版本的配置没有 `remoteSubagents` 字段，读取时自动使用上述默认值，无需迁移。

## 一次委派的流程

1. `start(request)` 校验 `request.prompt`：只接受非空文本块，拼接为一条文本（空文本或非文本块 → 启动错误）。
2. 解析目标（`request.cwd` 的最长镜像前缀，或默认远端工作区），取对应 SSH profile；没有可用目标、默认工作区已被移除、profile 不存在都会在启动时失败。
3. 检查并发上限（>0 时），然后建立一条新的 SSH/ACP 连接：`connectAcp` + `buildRemoteAcpLaunchSpec`。不向远端 advertise `elicitation` 能力，减少提问倾向。
4. `withTimeout(controller.ready, startTimeout)`；然后从 `sessionResponse.modes` 用 `resolvePermissionMode` 求所选权限的适配器 mode id，并 `setMode`。模式不存在或被适配器拒绝 → 启动错误，**不静默换别的模式**。Pi（`ownPolicy: 'always'`）不设置任何模式。
5. 返回 `{ id: randomUUID(), result, dispose }`；随后后台发送一次 `session/prompt`。`session/prompt` 的响应是完成权威；文本从原始 `session/update`（`agent_message_chunk` 与 `agent_message` 的 text 内容）按 `messageId` 分组收集，取**最后一条非空**回答。忽略思考、工具调用等其它内容。
6. 结果 `result` 永远 resolve（不 reject）：
   - `output`: `[{ type: 'text', text }]`（没有文本时为 `[]`）；
   - `stopReason`: `completed` / `aborted` / `error` / `max-tokens` / `refusal`（ACP `end_turn` / `cancelled` / `max_tokens` / `refusal` 等映射）；
   - `diagnostic?`: 固定、安全的原因短句，按 UTF-8 截到 ≤4096 字节，不含工具参数、文件内容、环境变量、凭据或原始 SSH/ACP 载荷。
   - `end_turn` 但没有文本回答 → `error` + 诊断「finished without returning a text answer」。
7. 结果上限 > 0 时按 UTF-8 字节截前缀，并在回答末尾附明确的截断说明（保留字节数 / 原始字节数 / 上限）；默认 0 不截断。截断不改变远端已产生的答案。
8. 正常完成由 `dispose()` 关闭 ACP 会话并回收 SSH 进程组；`dispose()` 幂等。

## 权限、提问与无人值守

- **运行中的权限请求（`session/request_permission`）自动允许**：复用 `lib/acp-requests.js` 的 `pickAutoPermissionOption`（优先 `allow_once`，其次 `allow_always`）并回复 `selected`。没有允许选项时回复 `cancelled`，本次委派以 `error` 结算并说明原因。
- **提问 / 表单（`elicitation/create`）**：无人值守无法回答，回复 `cancel`，立即以 `error` 结束并在诊断中说明「要求用户输入，无法回答，已取消」。
- 这些失败可能已有副作用（`acceptEdits` / `bypass` 下已做的修改不会回滚）；诊断只说明这次委派被取消，不声称撤销了改动。
- 取消或停止（DSH `interrupt`、`request.signal` 中止或插件释放）：若在运行，先发送 ACP `session/cancel`（当前实现等待约 5 秒），再关闭/回收传输；若在启动期，则关闭半开的 controller 并 reject `start()`。
- 若设置了最长等待（>0 分钟）：到点请求取消、关闭传输，结果 `error` + 超时诊断。**默认不设总时长**（0）；运行中的外部条目在 DSH 界面里没有 Stop 按钮，也没有取消按钮。
- 若设置了并发上限（>0）：正在执行（含启动中）的远端子任务达到上限时，新的 `start` 直接以启动错误拒绝，不排队。取消之后名额释放。DSH 全局每树 8 个的名额仍然存在。

## 模型与用户看到什么

- 工具调用立即返回 DSH 固定的 `started subagent <name>`；之后「子智能体」面板多一条静态条目（名字 + `description`）。外部条目**不可点击、不显示执行状态、不计进行中**，`list_agents` 不列出。
- 结束时父会话收到 DSH 原生完成通知（`source.kind: 'subagent-settled'` 的 user 消息）：`finished. It cannot receive follow-up messages. Its closing message:` + 回答；失败时 `failed before it finished.` + 诊断。
- 启动失败（无目标、远端依赖未准备、模式不支持、连接失败）直接成为工具调用的错误文本。
- 没有中间进度、不能中途发消息、不能追问/续聊/冷恢复；每次想再问就再委派一次。

常见失败诊断（实际是英文句子，面向模型）：

| 情况 | 诊断（节选） |
|---|---|
| 没有可用远端目标 | `No remote workspace is available for this conversation…` |
| 默认远端工作区已被移除 | `The default remote workspace is no longer registered…` |
| 远端依赖未准备 | `The remote ACP runtime is not ready (missing Node.js, adapter or CLI)…`；不会自动安装，需在远端工作区的「准备远端运行环境」确认 |
| 提问 / 表单 | `The remote Agent asked for user input; this delegation is unattended…` |
| 运行中权限请求无允许选项 | `The remote Agent requested a permission that could not be granted automatically…` |
| 总时长超时 | `The delegation exceeded its configured maximum wait (N min)…` |
| 连接中断 | `The connection to the remote host ended while waiting for the answer…` |
| 正常结束但没有文本 | `The remote Agent finished without returning a text answer.` |
| 并发上限 | `The remote subagent concurrency limit (N) has been reached…` |
| 启动超时 | `The remote Agent did not start within N seconds.` |
| 模式不支持 | `The remote Agent (…) does not offer/reject the configured permission mode "…".` |

## 实现位置

- `lib/remote-subagent.js`：三个提供方定义、prompt/目标解析、文本收集、截断、一次性 ACP 运行器（start / result / dispose / 总时长 / 并发名额 / 自动允许 / elicitation 取消 / 诊断）与提供方注册同步（按配置开关注册/注销）。
- `lib/config.js`：`remoteSubagents` 设置的默认值、校验与持久化；`normalizeRemoteSubagents` 接受旧配置缺省。
- `lib/index.js`：可选 `ctx.inject(['subagents'], …)` 注册提供方；`getHostPreferences` 返回远端子代理设置；`saveRemoteSubagents` 保存设置（含 bypass 确认与默认工作区校验）；Host 释放时注销并取消仍在运行的委派。
- `cordis.patch.yml`：三行 `@deepseek-ai/dsh-tool-subagent`（`remote_claude` / `remote_codex` / `remote_pi`，均 `maxDepth: provider-managed`）。
- `src/client/settings.js`（+ `settings.css`）：设置页的远端子代理分组、bypass 确认对话框与中英文文案。
- `tests/remote-subagent.test.mjs`、`tests/coverage-client-views-d.test.mjs`、`tests/modern-host.test.mjs`、`tests/client-settings-presentation.test.mjs`、`tests/remote-subagent-real-host.test.mjs`。

## 已验证与未核实

- 离线单测覆盖：prompt 校验、目标解析（最长前缀/歧义/默认/缺失）、文本收集（分块、完整消息、最后一条非空）、截断与诊断限长、stopReason 映射、权限自动允许（allow_once / allow_always / 无允许选项）、elicitation 取消、启动失败分类、模式不支持与拒绝、Pi 不设模式、启动超时、总时长、并发上限、dispose 幂等与有界等待、启动期/运行期 signal、运行器释放清理、配置默认/校验/持久化、开关注册/注销/挂载失败重试、设置页各控件与失败回滚。
- 第三方 bundle 的 patch 在真实 DSH 0.3.0-rc.2 上实测可加载：用临时 `DSH_HOME` 启动 `dsh --profile probe`（bundles 含 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 与本插件），真实 `dsh-tool-subagent` 挂出了三个工具，`subagents` 里出现三个提供方。该验证在临时 profile 中完成，未改动用户 profile。
- 真实主机（devbox，Kerberos）：Claude Code 2.1.307（交互 shell PATH 中的 `~/.nvm/versions/node/v22.23.2/bin/claude`，`/usr/bin/claude` 也在）、Codex `codex-cli 0.177.3`（`~/.local/bin/codex`）与 Pi `1.10.0`（`~/.local/bin/pi`）都可用；远端运行时已准备固定版本适配器（claude-agent-acp `0.109.1`、codex-acp `2.9.0`、pi-agent-acp `0.2.0`）。这三个 CLI 不在非交互 SSH 的 PATH 里，但插件通过 `/bin/bash -ic` 启动，交互 shell 的 PATH 包含 `~/.local/bin`，因此都能找到。真实委派：Claude `plan`（`4711`；单次 11.6–118.8 s，波动较大）与 `acceptEdits`（`DONE`，远端写入 `hello.txt = hello-remote-subagent`）成功；Codex 以默认 `bypass` 返回 `PONG`（约 5.9 s）；Pi 以其自身策略返回 `PONG`（约 4.1 s）。自动测试 `tests/remote-subagent-real-host.test.mjs` 覆盖 Claude `plan` / `acceptEdits`、Codex `bypass` 与 Pi 自身策略四次委派，远端临时目录均已删除。
- 真实运行中的权限请求自动允许与 elicitation 取消路径只由离线单测覆盖，未在真实 Claude/Codex/Pi 上触发。真实 GUI 的视觉与交互（设置页外观、完成通知样式）未在应用窗口中人工确认。
- 未设置总时长时，远端 Agent 卡住会一直占用该次调用的资源，直到 DSH 中断、插件释放或 Host 退出；插件没有提供额外的用户取消入口。
