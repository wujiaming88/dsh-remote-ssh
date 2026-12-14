# DSH 原生 UI 源码适配

## 约定

按用户确认的方案：**DSH 已有的控件、图标直接复制并本地适配；没有对应实现的远端功能自行实现，遵循原生风格。**

控件与图标不运行时导入 `@deepseek-ai/dsh-client-ui-primitives` 或其它 Harness Client 包：已复制的控件由插件维护，**不是宿主原生组件实例**，也不是仅改颜色的自绘近似版本。已有的 `contextMenu.button`、`conversation.chat.reasoning.content` 公开工厂，以及原生侧栏、文件标签页、设置容器继续使用。

**唯一的例外是助手回复的正文与代码块**（3.0.0-rc.143 起，`src/client/native-body.js`）。DSH 的插件指引（`dsh-agent-preset/skills/dsh-doc/references/practices.md`）建议第三方插件不要加载这个包：它的接口可能不经通知就变化，组件一旦出错会让插件占据的位置整块空白。所有者权衡后的折中：语法高亮、公式与表格依赖一整套解析、高亮和渲染流程，复制不现实，所以**只有正文与代码块**直接使用应用自带的 `MarkdownText` 及它自带的代码块；并且必须带回退——

- 运行时按名字向应用的模块表要这个包（`src/client/ui-primitives.js`），不 `import`；构建脚本只放行 `react` 与这一个名字（`build-client.mjs`）。
- 取不到这个包、导出里没有 `MarkdownText` 或 `MarkdownDelegateProvider`、或 DSH 的组件在渲染时抛错，就改用插件自己的渲染（`native-text-controls.js` 的 `MarkdownText`，属性与改动前相同），会话页面照常可用。抛错由插件自己的错误边界接住，之后本页面的正文直接走插件自己的渲染，不再反复尝试。
- 插件给应用组件的只有文案（经 `t`）、回复里图片的地址（由 `outputImageSource` 带证明字段生成）和对话里工具上报过的路径（`path-mentions.js`）；不给它打开工作区文件的委托，也不给围栏渲染器。
- 思考正文、工具输出、文件预览仍用插件自己的渲染器（它们各有针对插件结构写的样式座位）。
- 这个包的样式由应用的渲染器按模块记录安装，默认全局生效；只有当包在 Loader 配置项里显式设置 `__unstable_enable_client_isolation: style` 时才会被限定在它自己的 `data-plugin` 根之内（那样插件在自己的位置里使用它的组件就没有样式）。本次没有读到所有者 profile 的配置，见更新日志"没有确认的事情"。

## 来源与许可

核验基线：**DSH 0.2.2-rc.5 / Electron 44.7.0**，本机安装的 Desktop 发布件。独立 primitives 的 TSX/CSS 源文件未随此安装包分发，因此基础组件取自实际发布的 frontend JS/CSS，先格式化供阅读，**未执行或注入发布 bundle**。未以不对应版本的网上源码替代。

- JS 发布件：`@deepseek-ai/dsh-web-frontend/dist/assets/index-Ciz7DZxv.js`
  - SHA-256：`65411dabad4de33466b12643cf30376d3d41ea1b7ce10ce329e97c89992d308b`
- CSS 发布件：`@deepseek-ai/dsh-web-frontend/dist/assets/index-CSAdOBx6.css`
  - SHA-256：`d487cca8d8a97f1e0cc5eca02343528c873e544eb7ec3a5b323a0f035553551d`
- 部分页面样式来自同版本已分发的 UI 包源码，具体引用见相应 CSS 注释。
- 上游 MIT 许可和版权保留于 [第三方声明](../THIRD_PARTY_NOTICES.md)，随 npm 包一并分发。

格式化参考的临时绝对路径不属于运行时依赖；源码注释中的格式化行号只帮助这次核查。稳定身份是发布件名、版本、哈希和原符号。

**部分副本自 3.0.0-rc.145 起改为按 DSH 0.3.0-rc.1 的源码核对**（本机安装的 Desktop 应用内随包分发的 `@deepseek-ai/dsh-client-ui-*` 各包的 `src/`，直接读取，未执行也未注入）：输入框卡片下的一行、Checkbox、StateDot 的进行中加载器与 Input。安装的 DSH 版本与主题令牌以 0.3.0-rc.1 为准，这几处此前与安装版本有可见差异（键盘焦点环所用的令牌已不存在、添加按钮与发送键一大一小、复选框仍是带强调色的原生外观）。Button、Tag、Menu / Modal、工具行等其余副本仍取自 0.2.2-rc.5 发布件，尚未按 0.3.0-rc.1 重读；各副本头部的注释写明各自依据的版本。焦点环统一取安装版主题的 `focus.css`（`--dsw-focus-ring-width` / `--dsw-focus-ring-color`）。

**图标的核验基线自 3.0.0-rc.144 起是 DSH 0.3.0-rc.1 的源码**（控件、样式与对话视图的副本仍是上面的 0.2.2-rc.5 基线）。0.3.0-rc.1 的安装包带有界面包的源码，[图标库](../src/client/native-icons.js)的 62 份结构逐一与它核对：52 份取自 `@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts` 的 `ICON_ARTWORK`（应用把它们发布为 `dsw-icon-<glyph>-<weight>` 精灵、经 `icons/index.tsx` 的 `Icon…Regular` / `…Medium` 组件绘制），9 份取自同包的 `icons/shared-artwork.tsx`（引用图标 `ChatLinesOutlineArtwork`、`BrowseOutlineArtwork`）、`FileTypeIcon.tsx`、`FishLogo.tsx`，以及 `@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx`（发送、停止、发送中的三个内联 SVG）和 `@deepseek-ai/dsh-client-ui-chat/src/client/chat/RunningWhaleTail.tsx`（静止的鲸尾）；1 份是 Radix 闪电（见[第三方声明](../THIRD_PARTY_NOTICES.md)）。与 0.2.2-rc.5 的发布件相比，14 份有变化并已按 0.3.0-rc.1 更新：`api-outline` 的折角与横线加长；`close-fill` 与四个 chevron 的 viewBox 由 `0 0 16 16` 改为 `1 1 14 14`；`check-circle-outline`、`clock-outline`、`data-outline` 重画（描边的圆与勾、描边的表盘与指针、椭圆与描边的柱身）；`edit-outline` 的方框由填充改为描边；`plan-outline`、`think-outline`、`settings-outline`、`skill-outline` 只改了 viewBox（`.5 0 16 16`、`.75 .75 14.5 14.5`、`.5 .5 15 15`、`-.25 -.25 17 17`）。其余 47 份与源码相同，没有任何一份在 0.3.0 里消失或改名。每个来源文件的 SHA-256 记在模块的 `NATIVE_ICON_SOURCE_SHA256`，每个角色记着它的源文件与行。源码给每个描边路径带 `vector-effect="non-scaling-stroke"`，图标库沿用既有做法不复制它：插件在非 viewBox 的尺寸下画一个图标时，描边随图形缩放，应用则保持 1 或 1.3 px。

## 覆盖与适配边界

| 类别 | 实现 | 复制与保留边界 |
|---|---|---|
| Button / Input / Checkbox / Tag / StateDot | [基础控件](../src/client/native-controls.js)、[样式](../src/client/native-controls.css)、[加载器时钟](../src/client/ongoing-loader-clock.js) | Checkbox、StateDot、Input 自 3.0.0-rc.145 起按 DSH 0.3.0-rc.1 的 `dsh-client-ui-primitives/src/client/` 重写（`Checkbox.tsx`、`StateDot.tsx`、`Input.tsx` 与各自的 `.module.css`，`ongoingLoaderClock.ts`、`useOngoingLoaderClock.ts`；SHA-256 见下文）。**Checkbox** 自绘：`label > span.rssh-native-control > (input + 对勾 + 短横) + 文字`，输入是 16px 的方框（`--dsw-alias-border-l4`、`--dsw-radius-xs`、`--dsw-alias-bg-layer-1`），选中或混合时填 `--dsw-alias-button-primary-fill`，对勾是应用自己的 `check-outline`（12px），混合状态（新增的 `indeterminate` 属性，写进 `input.indeterminate`）显示 8px 短横；强制配色下交回原生外观。**StateDot** 的进行中状态是应用的 CSS 加载器（轨道，加一个转子里的两个半宽裁剪窗各含一段弧，全由 CSS 变换驱动，取代了原先的 SVG 与 `stroke-dasharray` 动画）；`ongoing-loader-clock.js` 是 `ongoingLoaderClock.ts` 的整体转写，每个加载器在锚定它的那一帧写入负的 `animation-delay`（`--rssh-state-dot-phase`），所以先后出现的加载器在文档时钟上同相，引擎重启动画时重新锚定（`data-state-dot-restart` 暂停三段动画）。插件给状态点的 `label`（`role="img"`）、`title`、`style` 与 `appearance` 保留。**Input** 的占位符取 `--dsw-alias-label-tertiary`，粗指针下输入字号 16px。Button 与 Tag 仍取自 0.2.2-rc.5 发布件（原符号 Pi / Ep），保留插件的 disabled/loading、错误标记、可访问名称等接口；Input 使用原生 wrapper 结构。 |
| 配置枚举选择 | 同一基础控件中的 SelectField | 当前基线没有独立通用 Select 导出；在复制的 Input 外壳中使用真实 HTML select 和原生 chevron，保留浏览器键盘操作、选项及 change 事件。此项是本地适配。 |
| Menu / Modal | [浮层控件](../src/client/native-overlays.js)、[样式](../src/client/native-overlays.css) | 原符号 zp / Zu / Ed / db；复制原生视图组织及样式。定位、焦点、Escape、键盘、生命周期由插件自己的 dialog/popover 边界负责，不复制宿主私有 Portal、全局焦点管理器或状态。 |
| 操作与状态图标 | [图标库](../src/client/native-icons.js) | 61 份原生 SVG 结构加 1 份开源结构、70 个语义映射（会话头部用应用自己的「新会话」与「层叠」两个图形，运行行的静止鲸尾取自 ui-chat）；每个原生映射记录原符号、0.3.0-rc.1 的源文件与行（见上文「图标的核验基线」）。执行段按主活动使用 browse/search/edit/api/think/plan/agent/sparkle 图标，compact 无活动摘要时保留 checklist-outline；读取使用 browse-outline，工具行命令使用 api-outline，通用工具使用 sparkle，不再将工具行全部映射成形似 `#` 的 code-outline。使用真实 path/fill/stroke/viewBox，不再散落手绘替代图标。每个实例隔离 SVG id。唯一的非原生图标是 `command` 角色的闪电，见[第三方声明](../THIRD_PARTY_NOTICES.md)；其路径逐字复制并按字符钉死，`line` 为 0，出处与许可记在 `note`。 |
| 文件图标 | [类型映射](../src/client/file-type-model.js)、[渲染](../src/client/file-type-icon.js)、[入口](../src/client/ui.js) | 插件自有的 VS Code 风格文件 glyph：按扩展名/特殊文件名识别语言、配置格式和图片，使用品牌色页面轮廓与 JS/TS/Py/Go/Java/JSON/YAML/Shell 等短标识；不复制 VS Code 官方主题资产。未识别文件保持中性文档，目录继续使用原生 folder 图标。 |
| 运行状态行 | [运行反馈](../src/client/transcript.js)、[状态模型](../src/client/running-tail-model.js)、[样式](../src/client/styles.css)、[鲸尾动画](../src/client/assets/running-whale@2x.png) | 复制同安装版 ui-chat `RunningStatus.tsx`、`RunningWhaleTail.tsx` 与 `ChatView.module.css:218–317`：对话最后一行只有一行（行高 28px、其上 4px、距上一行 12px、正文字号减 2px、数字等宽；12px 照应用的行距计，所以上一行自身的下边距在这一行跟随时让出，无论上一行是消息还是过程组，距离都相同），颜色取 `--dsw-alias-label-deep-diving` 与 `--dsw-alias-label-deep-diving-shimmer`（页面未定义时按主题的公式回退），无边框、不用主蓝。图标是应用自己的鲸尾 APNG，逐字节复制（出处、大小与 SHA-256 记于[第三方声明](../THIRD_PARTY_NOTICES.md)），由构建内联进 `lib/client.js`；遵循应用自己的规则：浏览器支持遮罩动画、且未要求减少动态效果、未开强制配色时播放，否则显示静止的鲸尾（应用 `RunningWhaleTail.tsx` 的 `REST_PATH`，登记在[图标表](../src/client/native-icons.js)的 `running-tail`）；观察不到会话时（状态栏正在显示连接提示）同样静止，时钟停在最后一次读数上。状态按优先级：等待审批 / 等待回答（应用审批卡的警示圆点，无流光）→ 正在运行命令 / 读取文件 / 搜索代码 / 编辑文件 / 访问网页 / 调用工具（取最近一个运行中调用的 ACP kind，多项时「等 N 项」；工具自己的标题留在工具行）→ 仅在 Agent 上报时显示的「正在压缩…」（Claude、Codex 的 `compaction`）与「正在重试模型请求」（Codex 的 `retryable`）→ 应用原句「深度求索中，用时 X ···」。不再显示“正在生成回复”“思考中”：没有 Agent 上报模型此刻在生成，回复与思考的文字在对话里增长即是标志。时钟取本轮开始事件的时间戳，至少显示 1 秒，等待期间继续计时，提示里写明包含等待。视觉隐藏的 `role="status"` 在状态词变化时播报一次，不播报时间。窄窗口只在状态词与时间之间换行，数字内部不换行，图标不收缩。会话已停止而轮次尚未合上时，这一行保留位置但不显示（应用的 `holding`），由轮次摘要在同一次提交里接替。连接状态仍只由输入区上方的单一 [ConnectionStatusBar](../src/client/connection-status.js) 说明。遵循原生 ChatGroupSeat/ProcessGroupHeader：标准分组下，实际 runningItem 组持续显示当前活动标题与运行状态并展开正文，纯思考组同样保留“思考中 · 运行中”；已结束过程组即使 Turn 尚未完成也立即恢复事实摘要并默认折叠。详细 history 与 verbose 保持各自明确选择的原生扁平策略。Turn 完成后恢复历史 disclosure，子 Agent 与非当前 Turn 保留独立结构。 |
| Read / Diff / Terminal / Code / Markdown | [文本视图](../src/client/native-text-controls.js)、[样式](../src/client/native-text-controls.css)、[回复正文](../src/client/native-body.js) | 原符号 GB / rW / ZB / Zb / Bp 等。复制原生 DOM/CSS 视图；继续使用现有安全 Markdown parser、diffLines、终端控制序列清理与可靠复制生命周期。没有接入私有 ANSI 彩色引擎。Read / Diff / Terminal / 工具标题的 Code 块与思考、工具输出、文件预览的 Markdown 仍由这里的复制视图画出。助手回复的正文与代码块自 3.0.0-rc.143 起由应用自带的 `MarkdownText` 画出（语法高亮、公式、表格、脚注），取不到或出错时回到这里的 `MarkdownText`，见上文"约定"。 |
| 用户/助手消息及操作栏 | [消息展示层](../src/client/native-message-view.js)、[样式](../src/client/native-message-view.css) | 复制 MessageItem/UserContent 用户栈、AssistantMarkdown 正文与停止标记、MessageIconActions。附件位于气泡前，操作栏在内容栈外；最新用户消息操作常显，历史用户消息及每轮最终完成回复的复制操作在 hover/focus 时显示；中途/流式助手回复不生成消息操作栏，取消/中断/结果未知不冒充完成。跨完整 transcript 按 session/turn 唯一选择最终回复，复制原文而不拼接过程消息；用户消息及工具输出复制不变。无 hover 能力设备保留可见入口，已有操作栏的显隐不改变布局高度。 |
| 每轮结束摘要 | [展示](../src/client/turn-summary-view.js)、[样式](../src/client/turn-summary-view.css)、[纯模型](../src/client/turn-summary-model.js) | 复制 `TurnProcessNodeView.tsx:19–59` 与对应 CSS:1–62（同安装版 ui-chat 包）：33px 行高、0.5px 底边、数字等宽字体、14px 邻接箭头。每个 Turn 只有一个摘要，但可管理多个执行段：仅连续且同 scope 的思考、工具、计划等记录成组，所有助手正文、输入和通知都保持独立及 canonical 顺序。追加输入分隔前后执行段，不跨输入移动旧输出。完成标题遵循原生 processActivity/processTitle：按不同调用数降序、首次出现顺序破平，取前三类并在更多类别时加“等”；ACP kind 优先，缺失/other 才使用明确工具名回退；Pi 明确的 web_search 名称可把宽泛 fetch 细化为网页搜索，不从标题或命令猜类型。成功完成不再重复右侧“已结束”。遵循原生 foldedReplies：默认“全部回复”在折叠时保留中间说明；“仅最终回答”使用完整 transcript 的 completed+endSeq scope→final 映射收起中间说明，root/nested 共享身份，展开恢复同一 keyed 行，缺少最终答复证据时不隐藏。root assistant 始终属于根回复流，真正 child-Session 回复保持 nested；可搜索隐藏使用 until-found/beforematch 与焦点 reveal，并补偿隐藏行的 flex gap。未插队的已完成 Turn 由摘要统一控制全部执行段；发现段间输入后外层始终可见、各段独立折叠，摘要已展开状态继承为各段默认展开，显式单段选择优先。工具详情仍独立折叠。只有 authoritative completed 且位于 endSeq 前的最终非空助手答复提供整轮复制；运行中、取消、中断或结果未知不伪造最终答复。无过程或始终展开模式使用静态摘要。耗时仅取实际 start/end 差值，历史摘要不批量触发 live announcement。 3.0.0-rc.130 起与 `turn-process.ts:53–58` 一致：只有正常完成的一轮在结束时自动折叠；已停止、已中断、已失败的一轮不折叠，摘要行是普通一行而不是开关（不能整轮收起），各分组仍由自己的组头开合。 |
| 工具行与详情 | [工具行](../src/client/native-tool-row.js)、[样式](../src/client/native-tool-row.css)、[适配模型](../src/client/tool-header-model.js) | 复制 ToolRow/DisclosureRow/TextShimmer 的结构与完整状态样式；取消 60/40 分栏，动作名称按内容宽度，摘要紧随其后。原生语义图标、IN/OUT、文件链接、Read/Diff/Terminal 使用原生展示组件。长脚本对齐同安装版 BashRow:128–133 与 bash-sample.module.css:15–22：命令使用 TerminalBlock、pre-wrap 与原生 150px 命令头滚动区；移除与已展示 command 重复的正文标题，保留独立说明及原始诊断值。无结构化 command 的多行标题只用 TextBlock 保留原文，不猜测执行类型。 |
| 排队与插队 | [队列展示](<../src/client/native-queue-view.js>)、[样式](<../src/client/native-queue-view.css>)、[发送策略](<../src/client/composer-delivery-model.js>) | 复制同安装版 ui-conversation QueueDock 和 submission-policy：输入框上方、36px 行、180px 队列滚动、0/1/N 折叠规则。公开 configForms 的 ui-conversation.busyEnter 决定 Enter/按钮模式，Ctrl/Cmd+Enter 互补。队列只用远端 authoritative 状态，支持原地编辑、原子撤回和单条立即发送；Claude 可用原生 later 优先级在最后一个前台 tool 完成后注入同一 turn，显式 now 与原生 Ctrl+Enter 一样可能抢占。详见[消息发送边界](<MESSAGE_DELIVERY.md>)。 |
| 输入区 | [输入展示层](../src/client/native-composer-view.js)、[样式](../src/client/native-composer-view.css)、[配置适配](../src/client/native-composer-model.js)、[模型选择器](../src/client/acp-model-select.js) | 复制完整 InputBar 的 root/card/overlay/scroll/grow/row/modes/standardControls/dock 结构，slots 转为受控 props；保留真实远端 mode/model/reasoning 配置。Codex、Claude Code 及公布同类能力的 Pi 复刻原生 ModelSelect 单触发器与两层菜单，模型名和 caption 推理强度合并展示，配置 ID 与权限模式仍独立。权威终态会对账草稿提交：成功补 ACK；失败/取消保留草稿但释放旧请求身份；运行恢复后的下一次显式发送自动重连并使用新 requestId，无终态的传输未知仍禁止换身份重放。明确 JSON-RPC error response 只结束失败 Turn 并回 ready，下一条直接发送；普通传输错误与超时才 dispose 并进入恢复。3.0.0-rc.145 起，卡片下那一行的几何按 0.3.0-rc.1 的 `InputBar.module.css` 重核：添加按钮与发送键同为 32px，发送键不再上浮 2px，行的内边距为 `4px 8px 8px`；用量触发器的字号取次级内容字号减 1px（`ContextMeter.module.css`）。 |
| 草稿与已发送附件 | [附件展示层](../src/client/native-attachment-view.js)、[样式](../src/client/native-attachment-view.css)、[尺寸/滚动模型](../src/client/native-attachment-model.js) | 复制 AttachmentRail/FileCard/MessageImage/ComposerAttachments 与 UserContent 附件行；64px 草稿 rail、单图 fit、多图 tile、原生文件卡。上传/接收记录与资源生命周期继续由远端适配层拥有；已发送图片复刻原生 `MessageImage + HistoricalImageCache`：`SessionClient` loader 按精确消息路由 single-flight 并提供同步 `peek()`，缩略图与弹窗共享同一 URL；订阅挂起保留缓存，SessionClient 释放时统一 abort/dispose，不跨会话或按 digest 跨消息推断所有权。 |
| 新建远端会话 | [会话选择](../src/client/session-setup.js)、[能力模型](../src/client/session-setup-model.js) | 复用共享原生 Menu chip、图标、Modal 和 Checkbox，对应同安装版 AgentPresetSeat / PermissionSelect 的交互边界。Claude 使用自身 Plan / Accept edits / Bypass；Codex 显示原生 Read Only / Workspace Write / Full access；Pi 只展示其 default 自主工具策略。高风险 mode 经明确确认，非法组合不提交。 |
| 文件/设置及其它远端流程 | 对应页面样式与共享控件 | 使用已复制的原生控件，保留远端数据绑定、权限、流式阅读锚点、懒加载、错误恢复和交互状态。 |
| 上下文占用进度环 | [usage](../src/client/usage.js) | 与原生 ContextMeter 的 14px viewBox、r=5.5、2px stroke、头尾角度和按百分比弧长对应。它是数据图表，不应换为静态图标；数据仍只取远端上报。 |
| 输入区统计 pill 与对话框 | [usage](../src/client/usage.js)、[样式](../src/client/styles.css)、[读数模型](../src/client/usage-model.js) | 复制同安装版 ui-chat `StatsPills.tsx`（.anchor/.pill/.label/.sep）与 `stat-dialog.module.css`（.panel/.title/.titleRule/.details）：图标加一到两段读数、以分隔点相连，点开为「标题 + 精确值 + 细线 + 两列列表」的对话框，各带 `data-composer-stat`。活动 pill 用 `gauge-outline`、用量 pill 用 `database-outline`，与原生一致；后者取自同一发布件，五条 path 已逐字节核对。数字只取远端上报，未上报的不渲染。 |
| `/` 命令菜单 | [菜单视图](../src/client/command-menu.js)、[样式](../src/client/styles.css)、[分组模型](../src/client/presentation.js) | 复制同安装版 ui-input-trigger `MenuView.tsx` 与 `MenuView.module.css` 的行：图标 + 名称 + 灰色别名 + 右对齐单行说明，34px 行、6px 8px 内距、6px 间距、13px/20px；节标题 23px、11px/16px/500。名称最宽 40%、别名 20%、说明 `flex:1` 省略号截断，完整说明保留在 `title`。**盒模型一并复制**：原生的 34px 以全局 `border-box` 为前提，本样式表没有该重置，故菜单内显式声明，否则同样的数字会渲染成 46px。交互照原生：行响应 mousedown 并阻止默认以保住输入框焦点，高亮跟 mousemove。原生有而这里没有的：逐行语义图标、本地化节名、Add 节与下钻——ACP `commands` 只带 `name/description/input`，agent 不报图标，不臆造。**分节按各 agent 自己的语汇**：codex（裸名为内建，`$name` 为技能）与 pi（`source:"skill"` 命名为 `skill:name`）分「命令 / 技能」两节，技能名去前缀、完整命令作灰色别名；Claude Code 不分节、不配图标——它自己的菜单就是一张平表，且线上内建、各作用域技能与插件子命令彼此无法区分，按唯一的 `(user)` 标签切会得到一个构造上就不对的节。选中后写入的始终是 agent 会收到的原命令（`/$name`、`/skill:name`），说明文字原样不动。命令一节的图标是开源的 Radix 闪电，见[第三方声明](../THIRD_PARTY_NOTICES.md)。 |
| 远端文件预览 | [文件面板](../src/client/files.js)、[类型映射](../src/client/file-type-model.js)、[轻量高亮](../src/client/syntax-highlight.js)、[预览组件](../src/client/syntax-preview.js) | 代码与配置默认只读语法高亮（注释、字符串、数字、关键字、配置键、XML 标签），Markdown 使用现有安全解析器渲染，JSON 先格式化；所有类型可切回源码编辑。图片支持 png/jpeg/gif/webp/avif/bmp/ico；SVG 作为安全文本/XML 源码预览，不直接执行。不引入第三方高亮运行时，超过 300k 字符回退纯文本。 |
| 历史分页与闪屏 | [滚动模型](../src/client/transcript-scroll.js)、[样式](../src/client/styles.css)、[历史分页](../src/client/history-pager.js) | 靠近顶部才加载，禁止定时自动翻页；每次追加旧消息前后用 item anchor 或 scrollHeight 差值还原阅读位置，滚动容器关闭浏览器自动 anchor，避免跳屏。快速页不显示加载文案（延迟 180ms），加载状态不触发整棵 transcript 重绘；历史请求与 live 订阅相互独立。 |

### 完整对话展示层与数据适配

本轮按用户确认扩大到**完整远端对话展示层**，不再只调整零散控件。展示副本只接收 props，不直接读取原生 Host 私有 Session/Chat/Lexical/附件 store：

- 既有远端事件/保留草稿 → 工具标题、配置选项、附件尺寸等纯模型 → 原生视图副本。
- 用户的发送、停止、模式切换、文件打开等意图 → 原有 ACP/SSH/文件授权回调。没有新建另一套会话状态机。
- 原生上层外壳（侧栏、工作区、设置）继续由 Host 提供，不复制整个应用，也不让远端操作误落到本地会话。

新增副本直接依据同一安装版中分发的源码（非推测的近似布局）：

| 上游包 | 源码组件/样式 | 本地边界 |
|---|---|---|
| `@deepseek-ai/dsh-client-ui-chat` | `src/client/chat/MessageItem.tsx`、`UserContent.tsx`、`AssistantMarkdown.tsx`、`MessageIconActions.tsx` 及对应 CSS | 本地消息展示层；事件分组、身份、文本/复制内容仍由既有 transcript 适配。 |
| `@deepseek-ai/dsh-client-ui-tool` | `src/client/tool/components/ToolRow.tsx`、`ToolRow.module.css`、`toolviews/GenericToolCard.tsx` | 本地工具行和完整详情；原生 DisclosureRow/TextShimmer 同时核对已分发 frontend。 |
| `@deepseek-ai/dsh-client-ui-conversation` | `src/client/skeleton/InputBar.tsx`、`InputBar.module.css`、`input/editor/DraftEditor.tsx` | 原生输入结构，远端 textarea 内容编辑适配，不复制 Host Lexical stores。 |
| `@deepseek-ai/dsh-client-ui-input-trigger` | `src/client/MenuView.tsx`、`MenuView.module.css` | 本地 `/` 命令菜单的行与节标题；命令清单、分节依据与图标全部取自远端 agent 的上报，不使用原生面向 Host 内建的硬编码分组表。 |
| `@deepseek-ai/dsh-client-ui-attachment` | `src/AttachmentRail.tsx`、`FileCard.tsx`、`MessageImage.tsx`、`client/ComposerAttachments.tsx` 及对应 CSS | 本地附件 rail/卡/图片，沿用授权加载器与上传回执。 |

InputBar 源身份（同安装版直接读取）：TSX SHA-256 `6832d81a8c45e515a41a0ef481b70441f433f26d1e858ac2647ab5dd8adb52a7`；CSS SHA-256 `31528d1dfe9d4dc7b214f9b2bfcff82cb1b51f77dd1516f58fe4cce247ebe360`。斜杠菜单源身份（同安装版 `dsh-client-ui-input-trigger` 0.2.2-rc.5）：`MenuView.tsx` SHA-256 `880b29a45616a5ec3bdcc3af5a7c0b250297284eacc49f8d43fe46167ed71c72`；`MenuView.module.css` SHA-256 `4fb11e83d827a3b59bf082451d66f78abe2003cd420592189e191afd46d10f4e`。其它来源组件及行号见各副本头部；临时格式化目录不构成运行时依赖。

按 DSH 0.3.0-rc.1 源码重核的副本，源身份（应用内 `@deepseek-ai/` 各包的 `src/`，直接读取）：`dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx` SHA-256 `bc481f0ffd6937ca7e68c53ea3ff331407ba9026ea29d8091d52c0c2c975f327`、`InputBar.module.css` `1723c376dbf666295c52ecf144bc2b8abb1642435d60b865b167cf468f7c6eba`、`ContextMeter.module.css` `16a27f508bd9649b891bc19206d396f703d3a98ffb70fab22c1a03bc9451e882`；`dsh-client-ui-primitives/src/client/Checkbox.tsx` `ac55fec37197c0cf7a2eb503f5c00381246fba326148cd507e64de1b8a402ada`、`Checkbox.module.css` `b85b5b4febcd39d62183af69063edce0f0342c13bd1855b136d9d796c057312c`、`StateDot.tsx` `763299e4317dfa2794b15f934df35a123c8184136007da4c04bdb2a586cf3c70`、`StateDot.module.css` `7c2ad14096b4ecf9792d831c570d3e195e998b3c3e9738315952933688a2a029`、`ongoingLoaderClock.ts` `38d9a7bc20ee589120118f4df656d348efffdfa62f6de1a501b14b74537e7b2f`、`useOngoingLoaderClock.ts` `8f31ff72a30052e3bd8df651ea9f25aeb7898bbab1cee80c4f387dd08e5e9e52`、`Input.tsx` `f418f7ea495f16c5c656e87f61c27d262f86f39e8bf14c33b8eeccfb41492b67`、`Input.module.css` `9e720c81ec2956e847d663656a78c882b72987bd001140e5656117bcd14a5727`；焦点环取 `dsh-client-ui-theme/src/styles/focus.css` `f7398e7730415592ab1e81cec36f8c5e23065becd06c050f0129a6fa44d247e8`。类名对应：`.control/.mark/.dash` → `rssh-native-control/-mark/-dash`，`.spinner/.spinnerTrack/.spinnerRotor/.spinnerClip/.spinnerArc` → `rssh-native-spinner(-track/-rotor/-clip/-arc)`，变量 `--dsh-state-dot-stroke/-inset/-phase` → `--rssh-state-dot-*`；时钟只把这一个私有属性名改成插件的名字，算法、状态与注释照源码。

### 有意保留的差异

- 远端 SSH / Kerberos、worktree、运行环境准备、审批/问卷、输出溯源、文件上传/覆盖确认等业务流程，仍由插件实现，不能改成操作本地 DSH 会话的原生数据源。
- 图片查看使用插件授权 URL 与资源生命周期边界，不将远端文件路径交给本地文件服务；原生同款视图不扩大读取权限。
- 工具行里 agent 读过的图片经 `tool-image` 授权 URL 打开：服务端回到日志，按 `seq`、generation、源 Session、`kind=read` 与 `locations` 原值复核那条 `tool_call`，复用输出图片的远端读取脚本、8 MiB 上限与四种格式；`rawInput` 不作为依据，工作区外的文本文件仍不打开，嵌套 agent 的读取不携带证明。打不开的路径在该行展开体内就地提示（`rssh-tool-unopened`，取原生 `label-secondary` / `state-warn-label`），不另起顶部横幅；原生 ToolRow 没有这个元素。
- 输入框卡片上方的两个提示位由插件渲染，原生 InputBar 没有错误提示位：`rssh-native-composer-notice`（`role="status"`，取原生 `interactive-bg-hover` / `label-secondary`）承载排队提示，以及「文本文件超出可贴入上限、已改为上传」的一次性说明；`rssh-native-composer-noticeError`（`role="alert"`，红色左边缘与文字取原生 `state-error-primary`，底色同提示位）承载附件校验、模式切换、目录拖入等操作失败，直到下一次操作才消失，离线时同样保留。对话记录顶部不再出现裸露的红字段落；连接状态仍由它自己的状态条表达，不混入这里。
- 打开会话时的全屏加载界面（`.rssh-status`，`data-kind="loading"`）延后 200 ms 才出现：Host 通常几毫秒内就回答，立刻显示只会闪一下；对已打开过的远端会话，路由直接显示 Host 上一次的答复并静默复核，不再经过加载界面。原生 DSH 会话由本地数据即时渲染，没有这个环节。该延后在 `prefers-reduced-motion: reduce` 下不生效。
- Markdown 的图片/数学等未支持语法不会因外观迁移而伪称支持；继续执行原有安全链接策略。
- 正文、代码及辅助文字在原生 DSW typography 基线上保留既有 Host 字体偏好轴；这是明确的本地适配。
- 完成未读回执、安静侧栏隐藏、真实 turn 计时、完整输出复制、unknown exit 不推断成功等既有行为不变。
- 类名使用插件前缀；不依赖宿主编译 hash 类名，不修改宿主 DOM，不伪造会话事件。
- 工具分类只使用 ACP 结构化 kind，不从自由文本标题或 shell 命令猜类型；自定义原始标题、完整命令、错误及诊断保留在展开体。缺少 Web/Image 等专用结构时使用原生 generic 卡，不生成缺失的 bytes、增删行数、时间或进度。
- 工具行遵循原生 `div[role=button]` 内含文件按钮的结构，不在真正的 HTML button 中嵌套 button；文件 click/Enter/Space 与行展开隔离。这不等于声称完全没有嵌套交互语义，仍需真实辅助技术验证。
- 文件按钮只对单一、明确的结构化 location 提供入口，路径原值传入已有授权回调；行号只用于显示，不拼进文件路径。多位置摘要不会整串点击只打开首个文件。
- 原生 InputBar slots 改为 props，受控 textarea 代替 Host Lexical/DecoratorPortals。保留 ACP 命令、文件提示、IME、键盘、草稿和 ACK 协议；不宣称获得原生富文本编辑器、所有第三方 slot 或完整原生 Markdown 扩展。
- 原生布局对多 ACP 配置项、超窄面板、图片缩放、长错误反馈作有界适配；优先继承 Host 字体/宽度轴，缺失时才使用 fallback。复制按钮继续使用原有安全异步复制实现，按实际能力省略 fork/消息时钟等控件。
- 输入框按 0.3.0-rc.1 重核几何时保留了三处与原生不同的做法：正文仍是受控的 `textarea`（不是 Lexical 编辑器）；附件校验、模式切换等失败仍显示在卡片上方的行内提示里（原生用 Toast），不是原生 InputBar 的元素；权限与模型的选择器仍是插件自己的浮层，权限触发器的内边距与字重与原生 `PermissionSelect` 略有差别，未在这次改动。
- 复选框与状态点按 0.3.0-rc.1 的源码重写，但 SelectField 仍是本地适配（0.3.0-rc.1 没有独立的通用 Select），Button 与 Tag 的样式仍取自 0.2.2-rc.5 发布件。

## 验证与后续升级

当前自动化测试数量见 [README](<../README.md>)，客户端构建包含 127 个模块（3.0.0-rc.145 起，多出的是加载器时钟）。连续执行段回归覆盖 canonical 顺序、追加输入分段、跨 scope 通知、运行到完成、历史 prepend、完整连续段身份保留及 split 后 key 防复用；37,179 个随机分页切片未发现顺序倒置。最终回复复制回归继续覆盖完成前隐藏、每轮唯一入口、历史回放、父子作用域、异常状态及中间助手行不生成完成操作栏。图片组件与共享 Modal 的真实渲染测试覆盖缩放、原字节下载、串行点击、失败重试、卸载后完成、头部操作区与焦点恢复；已发送图片另覆盖缩略图/弹窗共享 URL、重复打开不新增请求、StrictMode single-flight、重挂载同步 peek、来源切换与卸载后的晚到隔离，以及 Session 挂起保留和最终统一释放。新增 6 项长脚本展示回归，验证 heredoc 只在终端区域展示、缩进/空行和长命令完整保留、独立多行标题走字面文本视图，以及流式/历史回放一致；修复源契约测试以跟随标题过滤模型的新位置。新增整轮摘要的状态/时间/父子隔离、正文保留、外层折叠与焦点转换回归；独立复核发现的内层焦点折叠缺口已修复，覆盖完成时与 next-input 两条路径。纯模型、AST 与源契约测试覆盖组件接线、原生图标映射、公开模块边界、完整数据保留及交互控制逻辑；构建仍限制 runtime imports 为 Host React。独立源码/UX 复核发现并修复了复制 CSS 时的 SVG xmlns 命名误替换、窄面板多配置项挤压发送按钮、图片收窄后仍使用固定高度，以及 Host 宽度轴被本地声明覆盖/消费 fallback 不全的问题；附加回归覆盖这些边界。第一轮全量的旧 dock 结构断言已更新为实际 NativeComposerView 插槽接线，最终全量通过。

这些检查**不能替代浏览器视觉、Tab 顺序、原生 top-layer、实际滚动及焦点恢复验收**。当前没有连接的浏览器控制工具，因此不声称已经验证像素一致或真实页面交互。

后续升级 DSH 时，核对已安装版本的公开入口、发布件与主题合同，再有选择地同步本地副本；不要把这里的压缩符号或临时格式化行号作为稳定 API。安装、版本发布、提交和推送属于单独步骤，不因源码更新而自动执行。
