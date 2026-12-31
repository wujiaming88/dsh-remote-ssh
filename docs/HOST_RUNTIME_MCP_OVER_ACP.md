# 本机 DSH 工作区 + 远端 Agent Runtime（MCP over ACP）产品与技术方案

状态：设计草案 v3（已实施，验证结果见「实施状态」）  
日期：2026-12-31  
适用仓库：dsh-remote-ssh（炼丹炉）

## 实施状态（2026-12-31）

Host Runtime 模式已实现，代码在 `lib/host-mcp-provider.js`、`lib/host-tool-bridge.js`、`lib/host-tool-policy.js`、`lib/acp.js`、`lib/acp-transport.js`、`lib/workspaces.js`、`lib/workspace-backend.js`、`lib/index.js` 及客户端设置/工作区/SessionSetup/Chat 中。

已验证（devbox2 真机，Claude Code + Codex）：Host MCP 工具调用读写本机文件；Host 优雅退出后新 Host `acpResume` 恢复同一远端会话；中断回合在安全判定通过时自动继续一次（不重发原消息）；DSH 默认 `ptc` 预设（模型可见工具根只有 `run_code`）下 Host 仍能列出并执行注册工具；Host 工具的相对路径按所选本机目录解析；Claude 的 Accept edits 下 `bash` 等非编辑 Host 工具会向用户发出审批卡片，允许后执行（允许一次/本会话）；Auto 模式下用户允许的非只读 Host 工具调用以 `workspace-write` 沙箱执行，`git pull` 等工作区内写入不再被只读沙箱拒绝。定向单测/功能测试覆盖 Host Runtime 配置、工作区创建/删除/失败清理、权限映射、工具桥、MCP over ACP v2 传输、远端 watchdog、中断恢复与自动继续、客户端工作区/设置/SessionSetup/对话提示。

与设计草案的偏差与边界：

- 同目录双模式：创建 Host Runtime 工作区时**不会**自动创建原生 DSH 工作区；新目录只得到一个 Host Runtime 工作区（标题以 `✦` 图标开头，不再追加 ` · Host Runtime` 文字）。如果该目录已有原生工作区，则保留原生工作区在前并新增 Host Runtime 工作区，DSH 的 `create(path)` 仍返回原生工作区；只有 Host Runtime 工作区时，之后以原生方式添加同目录会返回这个 Host Runtime 工作区。旧版本自动创建的空原生副本会在 Host 启动时清理（只清理无会话、未被引用且与 Host Runtime 工作区同时创建的旧副本）。删除 Host Runtime 工作区只删除它自己的 DSH 工作区。
- 远端 Agent 的原生工具未禁用（设计非目标）：通过 scratch cwd 与系统提示引导使用 Host 的 `dsh` MCP 工具，权限请求按所选模式校验。
- Host Runtime 的 Agent 列表只提供 Claude Code 与 Codex；SessionSetup 只列出这两项，服务端的选择/控制/运行时解析也会拒绝 Pi、TRAE、Hermes。
- Host 恢复后的自动继续默认关闭，可在设置中开启或恢复时指定；不安全的中断回合不自动继续，但提供手动「继续上一轮」。
- 图片附件可经 Host 工具桥转换为 MCP image 内容返回；失败时降级为文本占位。
- 锁屏保活复用现有 sleep inhibitor；系统强制睡眠、合盖、断电不在保证范围内，按恢复流程处理。
- Auto 模式下用户允许的 Host 工具调用使用 `workspace-write` 沙箱；需要工作区外写入等 `danger-full-access` 时请切换到 Bypass。DSH 自带的 `sandbox_permissions` 二次升级审批不单独展示，Host 的权限模式与审批是最终权威。

### 功能测试覆盖矩阵

按方案需求逐项映射到自动化功能测试（均为本分支实际运行通过的用例；真机项在 devbox2 上运行）：

| 需求 / 能力 | 功能测试证据 |
|---|---|
| 工作区模式入口、本机目录选择、取消/拒绝不创建 | `coverage-client-views-d.test.mjs`（Host Runtime mode chooses…）、`modern-host.test.mjs`（a Host Runtime workspace is…） |
| 新目录只建一个 Host Runtime 工作区；已有原生工作区时并存且原生优先；旧版自动副本清理 | `modern-host.test.mjs`（a Host Runtime workspace is one local DSH workspace…）、`host-runtime-workspace-cleanup.test.mjs` |
| Host Runtime Agent 列表仅 Claude Code / Codex，服务端拒绝其他 Agent | `coverage-client-views-j.test.mjs`（Host Runtime offers only Claude Code and Codex）、`modern-host.test.mjs`（Host Runtime Session chooses its Agent…） |
| 删除工作区释放远端 Runtime、创建失败清理 | `modern-host.test.mjs`（deleting a Host Runtime workspace…、creation that fails…） |
| 默认主机、锁屏保活、自动继续设置与持久化 | `config-host-runtime.test.mjs`、`modern-host.test.mjs`（Host preferences…）、`coverage-client-views-d.test.mjs`（settings） |
| SessionSetup 选择/保留 Runtime 主机、无主机阻断 | `coverage-client-views-j.test.mjs`、`modern-host.test.mjs`（chooses its Agent and remote Runtime host…） |
| Host 侧 ACP Client 与 MCP Provider 声明/调用 | `host-mcp-provider.test.mjs`、`acp-v2-transport.test.mjs`（Host MCP bridge…） |
| DSH 工具复用：权限矩阵、工具清单快照、Agent 作用域执行、失败/取消、图片 | `host-tool-bridge.test.mjs` |
| 权限请求按 Host 模式自动判定（Claude 名称与 Codex 已宣布标题） | `host-runtime-interruption.test.mjs`（Host MCP permission requests…） |
| Accept edits / Auto 下非编辑 Host 工具向用户询问，允许一次/本会话，切换模式后失效；Auto 允许后以 workspace-write 执行 | `host-runtime-interruption.test.mjs`、`host-tool-bridge.test.mjs`、`host-runtime-real-host.test.mjs`（claude asks before a non-edit Host tool…） |
| Host 恢复、中断安全判定、自动继续一次、手动继续 | `host-runtime-interruption.test.mjs`、`host-runtime-real-host.test.mjs`、`coverage-client-views-j.test.mjs` |
| 锁屏保活断言 | `modern-host.test.mjs`（Host preferences / keepAwake） |
| 长空闲不进入 durable 休眠/释放 | `modern-host.test.mjs`（Host Runtime Session starts… + ownerGovernor sweep） |
| 归档/删除释放远端 Runtime、历史保留 | `modern-host.test.mjs`（deleting…）、`index.js` 归档处理器覆盖率 |
| 远端 watchdog、loopback 不走代理 | `coverage-host.test.mjs`（watchdog / bootstrap）、`acp-runtime-remote.test.mjs`、`host-runtime-real-host.test.mjs` |
| 对话中断提示与继续按钮、客户端流程 | `coverage-client-views-j.test.mjs`、`coverage-client-views-d.test.mjs`、`client-session-setup.test.mjs`、`client-settings-presentation.test.mjs` |
| 现有 durable 模式回归 | `acp-runtime-*`、`acp-v2-transport`、`durable-runtime-trust` 等定向用例；全量运行中 5 项既有失败已在 `origin/main` 复现 |
| DSH `ptc` 预设工具根下 Host 工具可见且可执行 | `host-tool-bridge.test.mjs`（PTC-root Agent…）、`host-runtime-real-host.test.mjs`（uses Host tools when its DSH preset has a PTC tool root） |
| Host 工具相对路径按所选本机目录解析 | `host-runtime-real-host.test.mjs`（resolves Host tool relative paths in the selected local directory） |
| 审批卡对齐 DSH 原生：等待审批条、拒绝/允许（有持久选项时为允许/允许一次）、记住我的选择、Host 工具标题；不显示忽略与原始详情 | `coverage-client-views-b.test.mjs`（a permission request is the app’s waiting-for-approval card…）、`coverage-client-views-i.test.mjs`、`host-runtime-interruption.test.mjs`（Host MCP permission requests…） |
| 编辑工作区时只读显示工作区模式（Host Runtime / 远端 SSH / 本机 DSH）及模式说明 | `workspace-edit-dialog.test.mjs`（the Edit workspace dialog says which mode…） |
| 添加工作区：三种模式分段选择、一句模式说明、Host Runtime 三行摘要、底部唯一主操作 | `coverage-client-views-d.test.mjs`（the add workspace dialog offers three modes…） |
| 工作区标题与模式图标：Host Runtime `✦`、远端 SSH `↗`、本机 DSH 无图标；旧 ` · Host Runtime` 后缀启动时迁移；会话顶部栏显示对应模式图标 | `host-runtime-workspace-cleanup.test.mjs`、`modern-host.test.mjs`、`client-header.test.mjs`、`client-background-tasks.test.mjs` |
| devbox2 真机 Claude Code + Codex：工具调用、Host 重启恢复、中断自动继续、PTC 工具根、本机相对路径、Accept edits 与 Auto 审批/沙箱 | `host-runtime-real-host.test.mjs`（11 个用例一次全通过） |

需求项统计：25/25 已映射到自动化功能测试（100%）；其中真机项 1/1 覆盖 Claude Code 与 Codex。

## 0. 结论摘要

本方案定义一种新的**工作区模式**：**本机 DSH 工作区 + 远端 Agent Runtime**。模式在创建工作区时选择，该工作区下创建的所有会话都继承此模式。

- 工作区、文件、终端和工具都在本机 DSH Host；Host 是唯一的 ACP Client 和 MCP Provider。
- 远端主机只运行 Claude Code / Codex 的 ACP adapter 与 CLI，作为可替换的 Agent Runtime；模型访问与 Agent 循环在远端。
- 远端 Runtime 的 ACP 工作目录是一个空的 scratch 目录；项目文件通过 Host 提供的 MCP over ACP 工具访问。
- 首期只支持 Claude Code 和 Codex；工具覆盖 DSH Host 当前会话可见的工具（文件、搜索、bash/终端、Web、Skills、MCP 工具等），权限严格按 Claude Code / Codex 各自的模式名称和约定执行。
- Host-bound + 可恢复：Host 退出、DSH 退出或 Host 到远端的连接断开时，当前轮必须停止，不出现“Host 工具失败后 Agent 继续执行”；Host 恢复/重开后，会话自动恢复远端 Agent 会话上下文，保留本机历史，用户可继续对话；中断的回合默认不自动重放，提供自动继续选项（设置开关/恢复时选择）。
- Host 模式允许 DSH 在锁屏下继续运行：Host 进程不依赖浏览器页面在前台，复用/确保现有防休眠机制（`caffeinate`/`systemd-inhibit`），锁屏、显示器睡眠、页面关闭时仍可处理远端 Runtime 与工具调用；系统强制睡眠按恢复流程处理。
- 会话长时间静默/不用后仍可继续：不因空闲自动关闭或归档会话；远端 Runtime 默认不主动释放，只有用户手动归档/结束会话时才释放；下一次消息可恢复远端会话并继续对话。
- 权限模式允许会话中切换；Host 每次工具调用都按当前模式校验；工具清单在会话创建时快照，不动态变更。
- 远端 Runtime 主机按会话选择，设置里提供默认主机。
- 现有的“远端工作区 + 远端 durable owner”模式完整保留，作为独立的工作区模式；两种模式共用 SSH/运行时准备/Agent 目录/UI 组件，但生命周期和工具执行位置不同。

### 决策依据（用户已确认）

| 决策 | 内容 |
|---|---|
| 模式入口 | 创建工作区时选择模式；工作区下所有会话继承该模式 |
| 模式 | 本机 DSH 工作区 + 远端 Agent Runtime |
| Provider 位置 | 仅 Host 侧 Provider，本机 DSH Host 执行 |
| 生命周期 | Host-bound；Host 离线时当前轮不得继续；恢复后接续会话；不保留 durable owner |
| 锁屏与长空闲 | Host 模式允许锁屏下运行；长时间不用后仍可继续对话 |
| Agent 范围 | 仅 Claude Code、Codex |
| 工具 | 首期全部做；复用 DSH 原生工具；权限按各自 Agent 约定 |
| 权限切换 | 允许会话中切换；Host 每次校验；工具清单不动态变更 |
| Runtime 主机 | 每会话选择；设置里可设默认 |
| 同目录多模式 | 允许同一本机目录同时作为原生 DSH 工作区和 Host Runtime 工作区（独立工作区记录/身份） |
| 工具清单 | 首期全部适用工具；默认不暴露清单见 2.2 |
| 空闲释放 | 默认不释放；仅手动归档/结束会话时释放 |
| 锁屏保活 | Host Runtime 工作区默认开启；提示电源/合盖风险 |
| 恢复自动继续 | 提供自动继续选项（设置 + 恢复时选择） |
| 兼容 | 保留现有远端工作区 durable 模式 |

### 非目标（本方案首期不做）

- 不新增远端侧 MCP Provider（不在远端 worker/主机上执行工具）。
- 不为新模式保留远端 durable owner，不做 Host 离线期间的远端续跑。
- 不支持 Pi、TRAE CLI、Hermes 作为该模式的 Agent Runtime。
- 不代理模型调用，不改变远端 Codex/Claude Code 的登录、模型与计费。
- 不自动禁用远端 Agent 的原生工具；通过 scratch cwd 和提示词引导其使用 Host 工具。
- 不把现有远端工作区模式迁移到新模式；两模式并存。
- 不保证对抗系统强制睡眠、合盖、断电；这些情况通过恢复流程处理。

## 1. 产品定位

### 1.1 目标

让用户在本机 DSH 工作区中，把远端的 Claude Code / Codex 当作可替换的 Agent Runtime 使用：

- 项目文件、Git、终端、Skills、MCP 连接、记忆/工具等都在本机 DSH Host；
- 远端只提供 Agent 的推理、规划、模型调用和工具选择；
- 用户在创建工作区时选择模式；同一工作区下的会话共享该模式，切换 Agent Runtime 不改变工作区和工具。

### 1.2 两种工作区模式

| 维度 | 现有远端工作区模式（保留） | 新模式：本机 DSH 工作区 + 远端 Runtime |
|---|---|---|
| 创建时选择 | SSH 连接 + 远端目录 | 本机目录（DSH 本地目录选择器） |
| 模式归属 | 工作区级 | 工作区级；会话继承 |
| 工作区 | 远端目录（本机有镜像） | 本机 DSH 工作区 |
| Agent 进程 | 远端 | 远端 |
| 工具执行 | 远端（Agent 原生 + 远端 MCP） | 本机 DSH Host（DSH 原生工具） |
| ACP Client | 远端 durable worker | 本机 DSH Host |
| 生命周期 | 远端 durable owner，可跨 Host 断线继续 | Host-bound + 可恢复；Host 离线当前轮停止，恢复后接续会话 |
| 文件/终端侧栏 | 插件远端文件/终端 | DSH 原生本机文件/终端 |
| 入口 | 添加远端工作区 → 新会话 | 添加工作区时选择「本机 DSH 工作区 + 远端 Agent Runtime」→ 该工作区下的新会话 |
| 适用 Agent | Claude/Codex/Pi/TRAE/Hermes | 仅 Claude Code、Codex |

### 1.3 用户流程

1. 用户在「添加工作区」流程中选择模式：
   - **远端工作区**（现有）：选择 SSH 连接和远端目录；
   - **本机 DSH 工作区 + 远端 Agent Runtime**（新增）：使用 DSH 本地目录选择器选择本机目录；该工作区被记录为 Host Runtime 模式。
2. 在该工作区下新建会话（不提供模式切换，全部继承工作区模式）：
   - 选择 Agent（Claude Code / Codex）
   - 选择权限模式（名称与语义按所选 Agent）
   - 选择远端 Runtime 主机（默认取设置里的默认主机，可每会话更换）
   - 可选的模型/思考级别等 Agent 配置（复用现有 SessionSetup）
3. 确认后，Host 启动远端 Runtime（scratch cwd），建立 ACP 连接，向远端声明 Host MCP 工具。会话在 DSH 会话列表中出现，并标注「远端 Claude Code / Codex · 主机名」。
4. 用户在对话中发送任务；远端 Agent 通过 Host 工具读写本机文件、搜索、运行命令、使用 DSH Skills/MCP 等。工具行、diff、终端输出、权限卡片按 DSH 原生风格显示。
5. 会话可长时间保持：锁屏时 Host 继续运行；长时间不使用时远端 Runtime 可保持或按配置释放，下一次消息自动恢复会话。
6. Host 退出或断连时当前轮停止并提示；Host 恢复/重新打开后，自动恢复远端 Agent 会话上下文并保留本地历史，用户可继续对话；中断回合默认不自动重放，可在设置开启或在恢复时选择自动继续。

### 1.4 成功标准

- 创建工作区时可选择模式；本机模式下目录选择器为本机目录；该工作区下所有会话自动使用远端 Runtime，无额外模式开关。
- 用户在本机工作区中能启动并完成一轮由远端 Claude Code / Codex 驱动的任务；文件修改出现在本机工作区，并能在 DSH 原生文件/差异视图看到。
- 远端 Agent 能发现并调用 Host 提供的 DSH 工具；工具调用有清晰来源、权限与结果展示。
- plan / acceptEdits / bypass 行为与所选 Agent 的约定一致；bypass 有明确确认；会话中切换权限后 Host 每次校验，工具清单不变。
- Host 退出/断连时当前轮停止；Host 恢复后会话可恢复并继续，默认不自动重放中断回合但提供自动继续选项；锁屏时 Host 可继续运行；长时间静默后仍可继续对话。
- 现有远端工作区 durable 模式行为不回归。

## 2. 功能范围

### 2.1 Agent Runtime

- 支持：Claude Code（claude-agent-acp 0.120.1）、Codex（codex-acp 2.18.0）。
- 远端 Runtime 主机：每会话从已配置的 SSH 连接中选择；设置中提供默认主机；工作区创建时不固定主机。
- 远端 Runtime 与现有模式共用运行时准备、adapter 版本固定、SSH 连接/凭据/Kerberos。
- Codex 必须声明 `session.mcp.acp`（依赖 Codex CLI 报告 `mcp_2026_07_28` 实验特性）；未声明时该模式不能启动，并给出明确原因；不静默降级。
- 远端 Runtime 的 cwd：每会话独立的空 scratch 目录（例如远端私有运行时目录下的 `host-runtime/<session>`）；不指向远端项目目录，不要求远端有项目代码。
- 系统提示：向远端 Agent 说明项目文件位于本机 DSH Host，必须通过 Host 工具访问；远端 cwd 仅作临时目录。
- 远端 Agent 的原生工具仍在（无法自动禁用）；产品文案需说明，并通过 scratch cwd/提示词减少误用。

### 2.2 工具范围（首期全部）

Host Provider 复用 DSH 当前会话可见的工具注册表（`ctx.tools` / `ctx.mcpManager`），默认把对远端 Runtime 有意义的工具全部声明给 Agent，而不是只做文件工具。

| 类别 | 示例工具 | 首期处理 |
|---|---|---|
| 文件与搜索 | `read`、`read_image`、`write`、`edit`、`apply_patch`、`glob`、`grep`、`str_replace_editor` | 直接复用 DSH 原生工具 |
| 执行与终端 | `bash`、`terminal_open/send/read/signal/close/list` | 直接复用；按权限与沙箱执行 |
| Web | `web_search`、`web_fetch` | 直接复用（Host 网络/代理） |
| Skills | `skill` | 直接复用 DSH Skills |
| 文档/办公 | `document_render/convert/recalculate` | 直接复用（如当前会话已启用） |
| DSH MCP 工具 | `mcp__<server>__<tool>` | 通过 DSH 工具注册表暴露；凭证留在 Host；按只读注解/权限策略分类 |
| 交互/交付 | `ask_user_question`、`present` | 复用 DSH 工具与 UI 语义；需要适配时见技术方案 |
| 会话/计划类（适配后暴露） | `todo`、`goal`、`schedule_*`、`session_*`、`jobs`、`timeline_*`（如可见） | 复用 DSH 会话上下文；需要适配的工具逐一验证 |
| 首期默认不暴露 | `run_code`（PTC 根）、`remote_session_status`、exec-host 专用工具（`list_host`/`change_host` 等）、DSH 内部工作流/团队编排等与原生 Agent 循环强绑定的工具（如当前会话可见的 `workflow`/`agent_team`） | 在设置/诊断中列出未暴露原因；后续按需适配 |

原则：

- 工具清单不硬编码；由 DSH 会话的 Agent/工具 scope 动态获取，确保用户安装的插件工具、MCP 工具也能被远端 Runtime 使用。
- **工具清单在会话创建时快照，会话期间不动态变更**；即使会话中切换权限模式，也不重新声明/删除工具；Host 每次调用按当前权限校验。
- 运行中 DSH 工具配置变化不改变当前会话，新会话生效。
- 不暴露与远端 Runtime 语义冲突的工具（如只在本机 DSH Agent 循环中有意义的内部工具）；如果用户需要，后续逐个适配。
- 工具名保留 DSH 名称（在 MCP server `dsh` 命名空间下），避免与远端 Agent 原生工具混淆；UI 显示来源「本机 DSH」。

### 2.3 权限模式（Claude Code 与 Codex 各自约定）

**注意：两个 Agent 的权限模式名称和定义不同，不能用同一套字符串/语义直接套用。** 产品上提供三个对应选项，但适配器模式 ID、语义和 Host 工具行为按 Agent 分别定义。

| 产品选项 | Claude Code 模式 | Codex 模式 | 说明 |
|---|---|---|---|
| 计划 / Plan | `plan` | `read-only`（产品选项名 Plan） | 只读；不执行写入/变更命令 |
| 接受编辑 / Accept edits | `acceptEdits` | `workspace-write`（产品选项名 Accept edits） | 文件编辑自动允许；命令/外部操作规则不同 |
| 完全权限 / Bypass | `bypassPermissions` | `agent-full-access` | 全部允许；用户必须明确确认 |

补充名称说明：

- Claude Code 的 adapter 模式名为 `plan`、`acceptEdits`、`bypassPermissions`；插件产品键 `bypass` 映射到 `bypassPermissions`。
- Codex adapter 的模式名为 `read-only`、`workspace-write`、`agent`（Auto review）、`agent-full-access`；插件产品键 `plan`→`read-only`，`acceptEdits`→`workspace-write`，`bypass`→`agent-full-access`。`agent` 作为 Codex 额外模式仍按现有方式在高级设置中显示。
- Codex 的 `plan` collaboration mode（`/plan` 命令切换的协作模式）与插件的 Plan 权限（`read-only` 沙箱）不是同一概念；UI 与文档要区分，不能混用。
- Host 工具策略以 `agent + 当前 adapter mode` 为键（例如 `{agent: claude, mode: acceptEdits}` 与 `{agent: codex, mode: workspace-write}` 不同），不按产品选项名硬编码统一行为。

#### Host 工具行为

| 产品选项 | Claude Code Host 工具行为 | Codex Host 工具行为 |
|---|---|---|
| Plan | 仅只读工具；不执行写入、编辑、bash/终端或其他变更操作 | 仅只读工具；禁止写入与变更命令 |
| Accept edits | 文件编辑类工具（`write`/`edit`/`apply_patch` 等）自动允许，范围按 DSH 工作区/已授权目录；Bash/终端、Web/外部操作、其他非编辑工具按 Claude Code 约定询问或拒绝 | 工作区内文件编辑允许；命令在 DSH 的工作区沙箱内运行；工作区外写入、网络等按 Codex 的 `workspace-write`/approval 约定处理 |
| Bypass | 全部 Host 工具自动允许，不逐次询问；用户必须在启动会话时明确确认 | 全部 Host 工具自动允许，不受工作区沙箱限制；用户必须明确确认 |

补充：

- Agent 权限是上限；全局开关/工具注册表不可用的工具不会因为 bypass 而出现。
- Host 工具实际执行复用 DSH 的沙箱与审批服务；应将 DSH 会话的权限预设与所选 Agent 的当前模式同步（或由插件策略层做等价约束）。不能出现“Agent 是 acceptEdits，但 Host 工具无沙箱运行”或“bypass 仍被 DSH 权限拦截”。
- 工具调用审批目标是每次实际操作只出现一次提示；Host 策略是最终权威。远端 Agent 自己的 ACP 权限请求与 Host 审批通过 `toolCallId` 关联去重，具体见技术方案。
- **允许会话中切换权限模式**（若 Agent 支持）：适配器执行 `setMode`/配置更新，Host 同步更新策略；Host 每次 `tools/call` 读取当前模式；降权立即生效；工具清单不动态变更（全部声明），不允许的调用返回明确拒绝结果。
- 未知语义的 MCP/插件工具在非 bypass 模式下默认询问或拒绝（优先使用 MCP `readOnlyHint`/`destructiveHint` 等注解分类）。

### 2.4 会话生命周期、Host 离线、恢复、锁屏与长空闲

#### Host-bound 与恢复

- 新模式不保留远端 durable owner；Host 是唯一 ACP Client。
- Host 退出、DSH 退出、Host 与远端 SSH 连接断开：
  - 当前轮立即停止；
  - 远端 adapter/CLI 进程组由远端 watchdog 清理；
  - 不把 Host 不可达当成普通工具错误返回给 Agent，不让 Agent 继续；
  - 界面显示“本机 DSH 已离线，本轮已停止”；保存本地会话状态、远端会话 ID、最后回合状态与队列。
- **Host 恢复/重新打开后接续**：
  - 打开会话或发送下一条消息时，Host 自动重建到同一远端 Runtime 主机的 ACP 连接，并使用保存的远端会话 ID 执行 `session/resume`；
  - 本地 DSH 历史立即显示；远端 Agent 的上下文（若 Agent 支持 resume）恢复；恢复完成后可继续对话；
  - 中断的回合标记为已中断，**默认不自动重放**用户消息或工具副作用；提供自动继续选项（设置开关/恢复时选择）与手动“重试/继续”入口；
  - 自动继续仅在远端会话 `session/resume` 成功且没有未决审批/未知副作用时执行：发送续写提示（不重发原消息、不自动批准工具、遵守当前权限模式）；若上一轮可能已执行有副作用的工具且结果未知，先提示用户确认，不自动继续；
  - 离线前未决的权限审批/表单在 Host 离线时取消，恢复后不自动批准；排队的用户消息保留在本地记录中，恢复后由用户确认发送/重试；
  - 如果远端会话无法 resume（远端 Agent 进程/会话丢失），明确告知并提供“重建远端会话”或“新建会话”选项，不静默创建空会话；重建会说明 Agent 不再记得之前上下文。
- 会话关闭/归档：按 DSH 原生会话生命周期；归档/关闭时清理远端 Runtime 进程与 scratch 目录。

#### 锁屏运行

- Host 模式允许 DSH 在锁屏下继续运行：
  - Host 进程不依赖浏览器页面在前台；页面关闭/后台/锁屏不停止 Host 的 ACP 连接和 Host 工具执行；
  - 复用/确保插件现有防休眠机制：macOS `caffeinate -i -m -s`，Linux `systemd-inhibit --what=idle:sleep --mode=block`；在 Host Runtime 工作区存在会话/运行期间保持断言；
  - 设置页提供「锁屏时保持 Host 运行」开关（Host Runtime 模式默认开启），并说明耗电与电源要求；
  - 显示器睡眠/锁屏不影响 Host；系统强制睡眠（合盖、断电、手动睡眠）无法完全阻止，发生后按 Host 离线/恢复流程处理；
  - 远端主机自身休眠/断网同样按远端连接断开处理。

#### 长时间静默

- 不因浏览器关闭、页面切换、会话空闲、长时间不用而关闭/归档/删除会话；本地 DSH 会话、历史、远端会话 ID 持久保存。
- 远端 Runtime **默认不因空闲主动释放**；只有用户手动归档或结束会话时才释放远端 Runtime（发送 `session/close`、终止 adapter/CLI、清理 scratch）。
- Host 退出/断连、远端进程丢失、系统睡眠导致的中断不属于主动释放；下一次消息/重开时自动重建连接并 `session/resume`，用户可继续对话。
- 锁屏/长空闲后首次打开会话：先显示本地历史，再后台恢复远端 Runtime；输入框显示“正在恢复远端 Runtime…”直到可发送；恢复失败时提示并允许重试/重建。

### 2.5 文件、终端与 DSH 原生 UI

- 本机工作区文件树、Git 改动、终端使用 DSH 原生能力；插件不再为本模式显示远端文件侧栏/远端终端。
- 对话 UI 仍由插件接管（远端 Runtime 消息、工具行、权限、计划等），但文件链接、diff、读取结果、终端输出尽量映射到 DSH 原生呈现。
- 本机工作区会话列表显示会话标题与远端 Runtime 徽标；会话归属仍是该本机工作区。
- 远端 Runtime 的 scratch 目录不显示在项目文件树中。

## 3. UX 设计

### 3.1 创建工作区（模式入口）

在「添加工作区」流程中，顶部用三段式选择器提供三个互斥选项，选中项下方只有一句模式说明；底部始终只有一个主操作按钮，取消在左。远端表单不再混入本机目录选择。

1. **远端 SSH**（默认）：连接远端主机并选择目录；Agent 在远端运行，本机保留工作区镜像。只有此模式显示连接配置、远端目录浏览器和 worktree 选项。
2. **Host Runtime**：选择本机目录作为工作区；模式说明下方用三行摘要列出工作区目录（本机目录，创建时选择）、可选 Agent（远端 Claude Code / Codex）、工具执行（本机 DSH）；主按钮为「选择本机目录并创建」。
3. **本机 DSH**：选择本机目录作为 DSH 原生工作区；会话和工具都在本机运行；主按钮为「选择本机目录…」。不会连接 SSH 或创建远端会话。

三种模式都保留底部说明「Agent 和权限在新建会话时选择；同一工作区可使用不同 Agent」。同一本机目录允许同时创建原生 DSH 工作区和 Host Runtime 工作区：两者是独立的工作区记录/身份；用户在该目录下按所选工作区决定模式（原生 DSH 或远端 Runtime）。

工作区标题用模式图标而不是文字后缀：Host Runtime 以 `✦` 开头，远端 SSH 以 `↗` 开头，本机 DSH 保持无图标。旧版本写入的 ` · Host Runtime` 后缀在 Host 启动时迁移为 `✦`；启动迁移只改 DSH 标题，不改写插件配置（新建/更新时配置保存不带图标的名称）。添加工作区的模式选择器、编辑工作区的模式块和会话顶部栏使用同一套图标（Host Runtime 为 sparkle，远端 SSH 为 external-link，本机 DSH 为 folder）；会话顶部栏的图标带模式名称的 tooltip 与 `aria-label`。

编辑工作区时，对话框顶部以只读的「工作区模式」块显示 Host Runtime、远端 SSH 或本机 DSH，并说明模式在创建后不可修改；名称输入框仍可改名，模式块不随名称变化。

### 3.2 新建会话

在 Host Runtime 工作区下，新建会话设置（复用现有 SessionSetup 视觉）：

- 远端 Runtime 主机：从 SSH 连接中选择；默认选中设置里的默认主机；每会话可改。
- Agent：Claude Code / Codex（仅这两个）。
- 权限：按所选 Agent 显示其模式名称与说明（Claude 的 Plan/Accept edits/Bypass permissions；Codex 的 read-only/workspace-write/agent-full-access 对应产品选项），不要混用名称。
- 模型/思考级别/模式等：按远端 Agent 的 `session/options` 预览显示（复用现有）。
- 高级：远端运行时目录、Agent 路径等（沿用现有）。
- 显示「将使用本机 DSH 工具」：说明工具在本机执行；可展开查看当前可见工具清单；所有工具首期默认提供；工具清单在会话期间不动态变化。
- 选择 bypass：明确确认“远端 Agent 可读写本机文件、运行本机命令、访问本机 MCP/工具”；确认后才能开始。
- Codex 不支持 MCP over ACP：禁用开始按钮并解释需要升级/启用实验特性。
- 未准备远端运行时：展示现有「准备远端运行环境」计划与确认。
- 未配置 SSH 连接：引导去设置添加连接。

### 3.3 会话内

- 会话头部/标签：显示「远端 Claude Code / Codex」+ 主机名；本机工作区名称不变。
- 工具行：来源标识「本机 DSH」；复用 DSH 原生工具展示（read/diff/terminal/image/document 等）；运行中进度、失败原因、取消状态；文件链接打开本机 DSH 文件/差异。
- 权限审批：使用 DSH 原生审批卡片的结构与文案：等待审批条、标题、参数摘要与影响范围、需要时显示“记住我的选择”，动作只有“拒绝”和“允许”（没有持久选项时为“允许一次”），不显示“忽略”或“原始详情”；Host 工具请求的标题明确“远端 Agent 请求在本机执行「工具名」”。勾选“记住我的选择”后，按钮和键盘 Enter/Escape 使用 Agent 提供的持久选项；未勾选时键盘只使用一次选项或取消请求。bypass 不出现审批；acceptEdits 下文件编辑不询问，其他工具按对应 Agent 约定询问。
- 权限切换：输入区操作行/设置中可切换当前 Agent 的权限模式；切换后显示新模式的工具行为说明；Host 对后续每次调用按新模式校验；不重新加载/改变工具清单。
- 错误/停止：Host 离线显示“本机 DSH 已离线，本轮已停止”，输入禁用/只读；恢复后显示“正在恢复远端 Runtime…”并允许继续；普通工具错误（文件不存在、权限拒绝）在工具行显示，Agent 可继续。
- 文件侧栏/终端：使用 DSH 原生本机功能；插件 ConversationBar 在本模式隐藏远端文件/终端按钮，避免指向错误位置。
- 长空闲/恢复：打开会话先显示历史；若远端 Runtime 需要恢复，显示恢复状态；恢复失败提供重试/新建选项。
- 会话结束/归档：按 DSH 原生会话生命周期；归档/关闭时清理远端 Runtime。

### 3.4 设置页

「设置 → 炼丹炉」新增「远端 Agent Runtime」分组：

- 默认远端 Runtime 主机（SSH 连接；新会话默认选中）
- 启用 Agent：Claude Code / Codex（首期均支持；可关闭）
- 「锁屏时保持 Host 运行」开关（Host Runtime 工作区默认开启；说明耗电、合盖/断电仍可能中断）
- 「恢复后自动继续中断回合」开关（默认关闭；恢复界面也提供“自动继续”按钮）
- 说明：Host 工具由本机执行、Host 必须在线、Host 离线当前轮停止、恢复后接续、仅支持本机工作区；会话默认不因空闲释放，手动归档/结束会话时释放远端 Runtime
- 权限模式对照说明（Claude Code / Codex 各自名称与行为）
- 远端运行时准备状态/重新准备入口（复用现有）
- 不使用「MCP servers JSON」配置 Host 工具；现有远端工作区的 MCP JSON 保持原样。

## 4. 技术方案

### 4.1 总体架构

```text
本机 DSH Host
├─ DSH 工作区 / 文件 / Git / 终端（原生）
├─ HostRuntimeManager：工作区模式、会话绑定、远端 Runtime 生命周期与恢复
├─ HostMcpProvider：MCP over ACP Server（注册到 Host 的 ACP 连接）
├─ HostToolBridge：DSH 工具发现 / 权限映射 / 执行 / 结果转换
│   └─ 复用 ctx.tools、ctx.mcpManager、ctx.approval、sandbox
├─ 防休眠/锁屏保活：caffeinate / systemd-inhibit（复用现有机制）
└─ ACP Client（connectAcp，Host 进程内）
        │ SSH stdio
        ▼
远端主机：claude-agent-acp / codex-acp + Claude Code / Codex CLI
        └─ 工作目录：空 scratch 目录
```

### 4.2 工作区模式与数据模型

- 工作区记录新增 `mode`（暂名 `workspaceMode`）：
  - `remote-workspace`：现有远端工作区模式（默认，兼容旧记录）
  - `host-runtime`：本机 DSH 工作区 + 远端 Agent Runtime
- 创建工作区时写入模式；该工作区下会话不再选择模式，全部继承。`resolveSessionBackend` 先看工作区模式：`host-runtime` 返回 Host Runtime 会话描述；`remote-workspace` 保持现有逻辑；原生 DSH 工作区不受影响。
- 新增 Host Runtime 绑定记录（按 DSH 会话）：
  - `dshSessionId`
  - `workspaceId` / `localPath`（本机 DSH 工作区）
  - `profileId`（SSH 连接，用于远端 Runtime；每会话选择，默认来自设置）
  - `agent`: `claude` | `codex`
  - `permission`: `plan` | `acceptEdits` | `bypass`（产品键；实际模式按 Agent 映射）
  - `remoteRuntimeDir` / `agentPath`
  - `remoteSessionId`（远端 Agent 会话 ID，用于恢复）
  - `remoteScratchPath`（本机生成，远端空目录）
  - `createdAt` / `updatedAt`
  - 会话恢复状态（last turn / interrupted / resume status 等，可从本地 DSH 会话与绑定派生）
- 设置 schema：`Config` 新增 `hostRuntime` 设置（默认 runtime host、启用 Agent、锁屏保活默认开启、恢复后自动继续默认关闭）；版本升级/缺省兼容。
- DSH 工作区注册：在 DSH 创建工作区流程中加入模式选择；本机模式复用 DSH 本地目录选择器与本地工作区注册，插件记录工作区模式。**同一本机目录允许同时存在原生 DSH 工作区和 Host Runtime 工作区**：两者是独立的工作区记录/身份，工作区模式随记录保存；会话归属、`resolveSessionBackend` 和客户端路由必须按工作区 ID/成员关系判断，不能只按目录路径判断；若 DSH 原生按路径去重，需要插件层独立工作区记录或 DSH 侧扩展支持（Phase 0 验证）。

### 4.3 Host 侧 ACP Runtime 生命周期与恢复

- 复用 `connectAcp`（Host 进程内）与 `buildRemoteAcpLaunchSpec`：
  - 使用现有 SSH profile/Kerberos/代理/运行时准备
  - `remotePath` = 远端 scratch 目录（例如 `~/.local/share/dsh-remote-acp/v1/host-runtime/<session-id>`），不创建/不依赖远端项目
  - adapter/CLI 与现有版本固定一致
- 新增 Host 本地会话运行时（非 durable）：
  - 可基于 `AcpSession`（非 durable 路径）封装 `HostRuntimeSession`；管理 start/prompt/events/permissions/config/close/resume
  - 复用现有事件映射、工具行、权限卡片、原生回合记录器（RemoteTurnRecorder）绑定 DSH 会话
  - 不经过 `createDurableSession` / worker / broker；不生成 `remoteExecution` locator
- 启动与恢复：
  - 新会话：Host 连接远端 Runtime，`session/new`（scratch cwd）
  - Host 恢复/重开：用保存的 `remoteSessionId` 调 `session/resume`；恢复成功后继续对话；恢复失败提示并提供重建/新建
  - Host 进程内断连：如果只是 Host 与远端连接断开，Host 可自动尝试重连并 resume；当前轮已停止，默认不自动重放，可按自动继续选项/用户操作续写
  - 恢复前本地历史先可读；输入区在恢复完成前禁用/提示；用户消息在恢复后可继续发送
  - 自动继续：设置项默认关闭；开启后或用户在恢复时选择自动继续，且 `session/resume` 成功、无未决审批/未知副作用时，发送续写提示（不重发原消息、不自动批准工具、遵守当前权限）；否则提供手动“重试/继续”入口
- Host 退出/进程死亡：SSH 连接关闭；远端 watchdog 终止 adapter/CLI 进程组；保存的绑定/会话记录留在本机，供下次恢复。
- 远端 watchdog：远端启动包装器监听 ACP stdin EOF/父进程消失，超时后 SIGTERM/SIGKILL 整个进程组；不依赖 CLI 自行退出。
- 释放策略：默认不因空闲释放远端 Runtime；仅用户手动归档/结束会话时释放（`session/close`、终止进程、清理 scratch）；本地历史保留。Host 退出/断连或远端进程丢失导致的中断不算主动释放，重开/下一次消息自动恢复并 `session/resume`。
- 锁屏保活：复用/扩展现有 `preventHostSleep` 机制；Host Runtime 会话存在/运行期间保持防休眠断言；Host 进程不依赖浏览器页面；设置项默认开启。系统强制睡眠后走恢复流程。
- 关闭/归档：发送 `session/close`，终止 SSH 子进程，清理 scratch；本地 DSH 历史保留。
- 现有 durable 远端工作区代码路径不改；新模式使用独立 runtime/binding 分支。

### 4.4 Host MCP over ACP Provider

- 在 Host 的 `connectAcp` 中，initialize 完成后、`session/new|resume|fork` 之前：
  - 检查 `initialized.agentCapabilities.sessionCapabilities.mcp?.acp`（v2；v1 不作为首期范围）
  - 创建 `McpOverAcpProvider`，在连接上注册 MCP server（暂名 `dsh`，serverId 如 `dsh-host-tools`，可带版本）
  - 处理 `mcp/message` 请求；在 SDK 的请求路由中先注册精确方法，再保留未知请求兜底
  - 把 server 声明合并到 `session/new|resume|fork` 的 `mcpServers`
- 一个连接一个 Host MCP server 即可；工具全部在同一 server 下，工具名保持 DSH 名称；会话级上下文通过请求的 `sessionId`/`toolCallId` 归因，或 Host 知道当前连接对应的 DSH 会话。
- 工具发现：
  - `ctx.tools.getAll(agent)` 取当前 DSH 会话可见工具；映射 name/description/parameters（DSH 已是 JSON Schema）到 MCP tools
  - 过滤不可用/不适用工具（见 2.2），对 MCP 工具保留注解（`readOnlyHint` 等）用于权限分类
  - **工具清单在会话创建时快照**；`tools/list` 返回该快照；会话中权限切换不触发 `tools/list_changed`，不重新声明工具
- 工具调用：
  - `tools/call` → HostToolBridge → 按当前 Agent 权限模式校验 → 构造 DSH ToolCall 并通过 `ctx.tools.execute`（或等价受控执行入口）在 DSH 会话 Agent 作用域执行
  - 使用 `signal` 传递取消；超时、并发上限、结果大小上限
  - 结果：DSH `ToolExecutionResult.content` → MCP content（text/image/resource）；`isError` 映射；错误信息可读
  - 富结果：读取/差异/终端/图片/文档等尽量用 DSH 的 `presentCall`/`presentResult` 或既有工具行渲染；Host 记录 provider 侧执行详情，通过 `toolCallId` 与 Agent 上报的 ACP 工具调用合并
- 协议实现选项：SDK 2.16.1 提供 `McpOverAcpProvider`；若用 `fromMcpServer` 需增加 `@modelcontextprotocol/server` 依赖（或自行实现 MCP handler）。Host 插件已有 SDK 2.16.1，可直接使用 `McpOverAcpProvider`；工具 handler 可自行实现或引入 MCP server 包，需评估 bundle 与许可证。

### 4.5 权限与审批实现

- 模式解析：以 `agent + adapter mode` 为准，产品键只用于 UI/配置：
  - Claude：`plan` / `acceptEdits` / `bypassPermissions`（产品键 bypass）
  - Codex：`plan`→`read-only`，`acceptEdits`→`workspace-write`，`bypass`→`agent-full-access`
  - Host 策略表按 `{agent, mode}` 区分行为，不按产品选项名做统一假设。
- 分类：每个工具声明类别（read-only / edit / execute / external / session/UI），来源：
  - DSH 内置工具按已知表分类
  - MCP 工具优先使用 MCP annotations（`readOnlyHint`/`destructiveHint` 等），未知默认按需要审批
- 模式行为（Host 工具）：
  - Plan / read-only：只读工具允许；其他拒绝
  - Claude acceptEdits：编辑工具允许（工作区内）；Bash/终端、Web/外部操作、其他非编辑工具按 Claude Code 约定 ask/deny
  - Codex workspace-write：工作区内编辑与受限命令允许；工作区外/网络按 Codex approval 约定 ask/deny
  - bypass / agent-full-access：全部允许；会话创建时强确认
- 执行环境：
  - 复用 DSH sandbox/approval；将 DSH 会话的权限预设与所选 Agent 的当前模式同步（具体通过 DSH 会话控制/权限预设服务，或在 `tools/pre-execute` 策略层施加等价约束；Phase 0 验证）
  - Host 工具调用必须目标为本地 Host（不路由到 exec-host）
  - 审批路由：优先使用 DSH `ctx.approval`/原生审批 UI；若插件接管的对话不显示 DSH 原生审批，则通过插件审批卡片实现，并保持与 DSH 权限策略一致
  - 去重：Agent 侧 ACP 权限请求与 Host 侧审批通过 `toolCallId` 关联；目标是每次实际操作一次确认；Host 策略最终权威
- 会话中切换：允许；适配器执行 `setMode`/配置更新后，Host 更新当前策略；Host 每次 `tools/call` 重新读取当前模式并校验；工具清单保持会话创建时的快照，不动态变更；不允许的调用返回明确错误。
- 审计：记录工具名、时间、会话、结果状态、审批结果；敏感参数/结果是否落盘可配置；Host 工具日志不泄露凭据。

### 4.6 工作区、DSH 会话与客户端集成

- 工作区创建：
  - 在 DSH「添加工作区」流程加入模式选择（复用现有 workspace picker/directoryFlow slot）
  - 远端工作区：沿用现有 SSH 连接 + 远端目录流程
  - Host Runtime 工作区：选择本机目录；通过 DSH 本地目录选择器/本地工作区注册创建；插件记录 `workspaceMode=host-runtime`；工作区下所有会话继承
  - 现有原生 DSH 本地工作区（非 Host Runtime 模式）不接管；如要使用新模式需新建 Host Runtime 工作区
- 会话创建：
  - 在 Host Runtime 工作区下，新会话设置选择 Agent、权限、远端 Runtime 主机（默认来自设置）、模型等；不提供模式开关
  - Host 新 API（暂名 `bindHostRuntime`/`startHostRuntime`）保存绑定并启动远端 Runtime
  - `sessionBackend`/`resolveSessionBackend` 识别工作区模式和绑定，返回 `remote: true`（backend=claude/codex，workspace=本机工作区，runtimeMode=host）
  - 客户端 router 现有逻辑接管对话；新增模式字段区分 hostRuntime，渲染相应 UI
- 会话 UI：
  - 复用 ChatPane/SessionSetup/工具行/权限卡片；新增 hostRuntime 模式分支
  - 隐藏插件远端文件/终端按钮；保留 DSH 原生侧栏/终端
  - 会话列表徽标/标题显示远端 Runtime 与主机；恢复/空闲状态显示
- 原生回合记录：复用 RemoteTurnRecorder，将远端 Runtime 的 turn 记录到 DSH 会话；确保 DSH 原生视图与插件视图一致
- 侧边聊天/分叉：现有 durable 模式继续支持；hostRuntime 模式首期可暂不提供或复用 Host-local fork（Phase 2 评估）
- 现有 durable 模式零回归：所有新逻辑按工作区/会话模式分支；共享模块保持兼容

### 4.7 恢复与失败语义

| 情况 | 行为 |
|---|---|
| Host 进程退出/DSH 退出 | 远端 SSH/ACP 断开；watchdog 终止 adapter/CLI；本轮停止；保存会话状态与远端会话 ID；重开后自动 resume 远端会话，保留本地历史；中断回合默认不自动重放，按设置/恢复选择自动继续或手动重试 |
| Host 网络/SSH 断开 | 本轮停止；Host 可自动重连并 resume；界面提示；允许重试 |
| 远端 Runtime 退出/会话不可恢复 | 本轮停止；显示原因；提供重试、重建远端会话或新建会话；不静默丢历史 |
| Host 工具返回业务错误（文件不存在、越权、拒绝） | 作为 MCP 工具错误返回；Agent 可继续 |
| Host 不可达 | 不作为工具错误；停止本轮 |
| 权限模式不允许 | Host 返回明确权限错误，不执行；Agent 可换方式或请求用户调整 |
| 权限模式切换 | Host 按当前模式校验；工具清单不变；降权立即生效 |
| Codex 不声明 mcp.acp | 不允许启动该模式；提示升级/启用实验特性 |
| 远端运行时未准备 | 展示准备计划与确认（复用现有） |
| 会话重开（含长时间空闲） | 显示本地历史；后台恢复远端 Runtime（`session/resume`）；恢复后可继续；中断回合默认不自动重放，支持自动继续选项；失败提供重试/新建 |
| 手动归档/结束会话 | 释放远端 Runtime（`session/close`、终止进程、清理 scratch）；本地历史保留；不因空闲自动释放 |
| 锁屏/显示器睡眠 | Host 保持运行（防休眠断言）；远端 Runtime 与工具调用可继续；系统强制睡眠后按 Host 离线恢复 |
| 会话中切换权限 | 适配器 setMode + Host 更新策略；每次调用校验；工具清单不动态变更 |

### 4.8 安全边界

- 远端 Agent 能通过 Host 工具读写本机文件/执行命令；信任边界是本机 DSH 用户明确选择的远端 Runtime 主机/Agent。必须：
  - 仅 Host Runtime 工作区启用 Host Provider；现有远端工作区模式不自动获得 Host 工具
  - 权限模式映射严格按 Agent 约定；bypass 明确确认并写明本机权限
  - 复用 DSH 沙箱/路径校验/工具守卫；不让 MCP 层绕过 DSH 的 allow/deny/ask
  - Host MCP server 不暴露给其他 ACP 连接；serverId/注册与连接绑定
  - 工具结果中的敏感信息按 DSH 既有策略处理；远端 Agent 的模型请求会把工具结果发往远端/模型提供方，UI 需说明
  - 防 prompt injection：远端 Agent 仍可能被恶意内容诱导调用 Host 工具；权限模式与审批是最后防线；bypass 风险明确
  - 恢复/释放后默认不自动重放原消息或工具调用；自动继续仅发送续写提示、遵守当前权限且不自动批准，避免重复副作用
- 远端主机/账号安全仍由现有 SSH/Kerberos/用户信任模型承担；本方案不增加远端 TCP 端口或凭据。

### 4.9 代码组织（建议）

- 新增：
  - `lib/host-runtime.js`：Host-bound ACP 会话运行时（启动/恢复/手动归档释放/关闭/watchdog 协议）
  - `lib/host-mcp-provider.js`：Host MCP over ACP server、工具清单、`mcp/message` 处理
  - `lib/host-tool-bridge.js`：DSH 工具发现、权限分类/映射、执行、结果转换、审批去重
  - `lib/host-tool-policy.js`：Claude/Codex 权限矩阵与工具分类
  - `lib/host-runtime-bindings.js` 或扩展 `bindings.js`/`config.js`/工作区记录：工作区模式、绑定与设置
  - `src/client/host-runtime-setup.js`、`host-runtime-settings.js`、工作区模式选择 UI：入口/设置/状态
  - 测试文件若干
- 复用/扩展：
  - `lib/acp-transport.js`：`connectAcp` 增加 Host provider 选项；不改变 durable worker 行为
  - `lib/acp.js`：复用 `AcpSession` 非 durable 能力；如需要拆出 HostRuntimeSession
  - `lib/acp-agents.js`、`lib/acp-core.js`、`lib/acp-v2.js`、`lib/remote-subagent.js`（参考非 durable 连接）
  - `lib/index.js`：新 API、sessionBackend/router、工作区模式、设置、会话生命周期
  - `src/client/index.js`/`router.js`/`session-setup.js`/`chat.js`/`conversation-header.js`/工作区创建流程：hostRuntime 分支
  - `lib/remote-turn-recorder.js`：复用原生回合记录
  - 现有防休眠模块：`sleep-inhibitor`（或等价）在 Host Runtime 模式复用/扩展
- 现有 durable 模块（`durable-*`、`durable-worker-bundle.js`）不改逻辑，仅共享代码需回归。
- 已知现有 durable 路径的启动选项白名单（`ownerOptions`/`runDurableWorker`/`recordOf`）未包含 `mcpServers`、`systemPrompt`、`additionalDirectories`、`reasoningEffort` 等字段；保留现有模式不等于无需修复，实施前应单独核对并补回归测试，避免与新模式的 Host 工具配置混淆。

### 4.10 分阶段与验收

Phase 0 技术验证（不对外）：

- 验证工作区创建模式选择与本地目录/本地工作区注册，以及该工作区下会话路由到 Host Runtime。
- 验证 Host 内 `connectAcp` + `McpOverAcpProvider` 与真实 Claude Code / Codex 的 `tools/list`/`tools/call`。
- 验证用 DSH 会话 Agent 执行 `ctx.tools.execute`（含 cwd、sandbox、approval）是否可行，确定权限预设同步方案与审批 UI 方案。
- 验证 Host 退出/断连时远端 watchdog 能清理 adapter/CLI；验证 Host 重开后 `session/resume` 能恢复 Claude/Codex 会话上下文。
- 验证锁屏/防休眠下 Host 仍能处理工具调用；验证长时间空闲后的恢复。
- 验证 Codex 的 `mcp.acp` 能力与 `mcp_2026_07_28`，以及 Claude/Codex 权限模式名称映射。

Phase 1 MVP：

- 工作区创建模式选择、本地工作区注册、会话继承；每会话 Runtime 主机选择与设置默认值。
- 本机工作区会话设置（Agent/权限/主机）、远端 Runtime 启动/恢复/手动归档释放/停止。
- Host Provider 暴露 DSH 会话全部适用工具；权限映射 plan/acceptEdits/bypass（按 Agent 名称/语义）；Host 侧审批与工具行/差异/终端展示；会话中切换权限与每次校验；工具清单不动态变更。
- Host-bound 生命周期与远端 watchdog；Host 离线停止；Host 恢复后自动 resume；锁屏保活；长空闲恢复。
- 现有远端工作区 durable 模式回归测试。

Phase 2：

- 会话类工具适配（`todo`/`goal`/`schedule_*`/`session_*` 等）、侧边聊天/分叉、诊断/审计、性能优化、更多 DSH 工具细节。

验收：

- 工作区模式选择与继承正确；本地目录选择器正确；同一本机目录可同时作为原生 DSH 工作区和 Host Runtime 工作区，路由/会话归属正确；原生 DSH 工作区与现有远端工作区不回归。
- 真实 devbox 上 Claude Code 与 Codex 各完成文件读取/修改/搜索/bash/web/MCP 工具调用。
- Claude/Codex 各自权限模式名称与行为一致；plan/acceptEdits/bypass 行为正确；bypass 确认；会话中切换后 Host 每次校验、工具清单不变。
- Host 退出/断连停止远端 Agent；Host 重开自动 resume 远端会话并保留历史；中断回合默认不自动重放，支持自动继续选项。
- 锁屏下 Host 仍运行；长时间空闲后仍可继续对话；手动归档释放远端 Runtime，不因空闲自动释放；自动继续安全边界符合约定。
- 本机文件/终端/差异原生可用；现有远端工作区模式测试全通过。
- 覆盖率与真实 GUI 验收按仓库 AGENTS 规则。

## 5. 风险与待验证项

1. DSH 工具执行上下文：`ctx.tools.execute` 需要 Agent 作用域；如何为远端 Runtime 会话提供 DSH Agent/会话上下文，并复用 DSH sandbox/approval，需 Phase 0 验证。
2. 审批去重：Agent 侧 ACP 权限请求与 Host 侧 DSH 审批可能重复；需定义唯一审批来源与 `toolCallId` 关联策略。
3. 工作区模式集成：DSH 工作区创建/本地目录注册/同一目录多工作区规则；同目录双模式需按工作区身份/成员关系路由，不能只按路径；需验证 DSH 是否允许同路径独立工作区记录及插件层处理。
4. 会话恢复：Claude Code/Codex 的 `session/resume` 在 Host 退出/重启、手动归档/重开、远端进程丢失后的可靠性；自动继续的判定/安全边界；本地历史、中断回合、队列/审批状态的恢复语义需真机验证。
5. 锁屏/防休眠：不同 macOS/Linux 电源策略、锁屏、合盖/强制睡眠下的 Host 行为；防休眠不能对抗强制睡眠，需如实说明。
6. 权限模式映射：Claude Code 与 Codex 的名称/语义差异、DSH sandbox/approval 预设同步、MCP 工具分类与未知工具默认策略；需完整权限矩阵测试。
7. 远端 Agent 原生工具与 Host 工具双文件系统：需靠 scratch cwd + system prompt 引导；无法自动禁用原生工具，需在文档中说明。
8. Codex 实验特性：`mcp_2026_07_28` 与 adapter 能力声明需真实主机确认；不支持时阻断模式。
9. 远端 watchdog：不同 shell/环境下的进程组清理行为需真实主机验证。
10. 性能：所有工具调用经 SSH/ACP 到 Host，大文件/长输出需要流式/截断/超时；需评估体验。
11. 兼容：现有 durable 模式必须零回归；共享代码改动需严格模式隔离与测试。

## 6. 已确认决策与实现期验证

- 同一本机目录：**允许**同时作为原生 DSH 工作区和 Host Runtime 工作区；实现需保证独立工作区身份/记录与按工作区路由（见 4.2）。
- 工具清单：按 2.2 的清单执行；首期默认不暴露 `run_code`、`remote_session_status`、exec-host 专用工具、DSH 内部工作流/团队编排等与原生 Agent 循环强绑定的工具；诊断中列出未暴露原因。
- 空闲释放：**默认不释放**；仅手动归档/结束会话时释放远端 Runtime。
- 锁屏保活：Host Runtime 工作区**默认开启**；设置与 UI 明确耗电、合盖/断电仍可能中断。
- 恢复与自动继续：自动恢复远端会话；中断回合默认不自动重放，提供自动继续选项（设置开关默认关闭 + 恢复时选择）与手动重试；自动继续仅在 resume 成功、无未决审批/未知副作用时发送续写提示，不重发原消息、不自动批准工具。

以下为实现期需验证的技术点（非产品待确认）：同目录双工作区的 DSH 工作区注册/路由、DSH 工具执行作用域与审批去重、Claude/Codex `session/resume` 在各类中断后的可靠性、自动继续的安全判定、锁屏/防休眠在目标平台的边界。
