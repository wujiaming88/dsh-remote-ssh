# 断网与 Host 重启恢复

## 能力及适用范围

本实现为新建的远端会话提供独立的远端执行所有者（owner）。SSH 只传递命令和状态，不再拥有 Agent/ACP 的生命周期。因此，本机断网、SSH helper 退出、DSH Host 正常退出或被强制终止，不会主动取消已接纳的远端任务。

重新打开原会话时，Host 使用保存在当前 DSH profile 内的私有 locator，连接**同一个 owner**，补取 canonical generation/seq 事件、任务快照及待处理权限/表单请求。不会因为重连重新调用 ACP initialize/new/resume，也不会根据聊天文本重建并重发 prompt。未发送的浏览器 File 对象仍不跨应用重启恢复。

这不追溯保护旧版直接使用 SSH stdio 启动的正在运行任务；旧会话恢复历史与继续同一个活跃执行不是一回事。

**原 owner 已不在时。** 远端主机报告原 owner 已不存在、且没有留下结束记录时（主机重启、进程被杀），接管一律拒绝（`remote_broker_lost`），不重发任何消息；Host 把这次拒绝记入会话记录。界面对这种状态提供「重建远端执行」，需要二次确认：Host 归档原运行目录并启动新的 owner，Agent 新建会话而不尝试恢复原会话，对话记录中写入一条提示，说明 Agent 不再记得之前的内容。本机保留的对话记录不受影响。

## 排查「正在唤醒远端…」

机器指标是独立的 SSH 采样，顶部也可能先显示仍然新鲜的缓存；它不是 Agent 就绪信号。打开休眠会话时，页面并行请求历史和恢复。收到有效的恢复响应就通知视图结束唤醒提示，不等待历史；消息订阅仍等到历史游标确定。

**复现时怎么取证。** 在浏览器开发者工具的 Console 打开 Info 级别和 Preserve log（保留日志），按 `[remote-wake]` 过滤。一次打开有一个 `wakeTraceId`；复制该 ID，在本地使用中的 DSH profile 下的 `data/remote-acp/v3/wake.log` 和上一份 `wake.log.1` 中搜索即可。不必开启 SSH 调试或导出整份会话。没有浏览器日志时，仍可按复现时间在 Host 文件里找到最近一次唤醒。

| 观察点 | 能解释的等待 |
| --- | --- |
| 浏览器 `waiting_published`、`history_request/response/published`、`resume_request/response/published` | 历史和恢复谁先到；恢复到通知订阅者之间过了多久。`published` 不是屏幕像素绘制完成。 |
| Host `received` → `record-ready`；`permit-wait` → `permit-acquired` | Host 进入处理后解析会话、等待唤醒名额的时间。 |
| Host `resume-start` → `ssh-spawn` → `launcher` | 到本地 SSH 子进程成功启动；再到 Host 收到远端交互式 shell 的 Node 路径标记。这段包含建连、认证、shell 和标记回传，不能单独称为 SSH 握手。 |
| Host `launcher` → `attached` → `resume-returned` → `completed` | 到 Host 校验并应用首次附着快照，再到恢复调用、整个处理函数返回。`completed` 不是浏览器收到响应。 |

按同一端的 `elapsedMs` 比较；Host 另有相邻阶段的 `deltaMs`。不能直接相减两端的时钟，也不能把缺失阶段解释为零耗时。例如直接复用活跃会话只有 `reuse-live` 而没有新 SSH。失败看 `failed` 之前最后一个已观测阶段。关联 ID 用于一次打开，不是会话 ID；旧客户端或无法生成 ID 时照常恢复，但不会生成这组关联日志。

Host 只写阶段、时间和关联 ID，不写聊天内容、会话路径、命令、凭据或原始错误。文件权限为 `0600`，当前与上一份各最多 256 KiB；异步写入，磁盘异常、队列过满或进程异常退出可能丢记录，不影响唤醒。浏览器侧记录在控制台，不写入远端。

## 从 rc.17 及更早版本升级与回滚

- **安装前先结束旧版活跃任务。** 热升级会卸载旧 Host 插件；旧版 dispose 仍会清理本地待审批/队列并关闭 SSH transport，不能把新实现的断网保护追溯到旧的 live 对象。确认所有任务已完成且没有等待权限/问题后再安装。
- 旧 v3 会话历史可以向前恢复，但会建立新的 durable owner 并使用 adapter 的 session/resume；这不是把旧的活跃执行无缝迁移到新进程。不兼容的 v1/v2 schema 仍明确拒绝。
- **不要在 durable owner 仍活跃时原地降级到 rc.17。** 旧版可能接受同为 v3 的记录，却不识别新的 owner locator，随后启动另一 adapter，而原 owner 仍在运行。回滚前必须用新版明确结束全部 durable 会话并确认 closed；保留私有恢复数据，不直接删除 locator。

## 生命周期

- **切换界面、关闭页面、断网、退出 DSH、归档**：只释放本地订阅/连接；不等同于终止远端任务。归档仍服从原生 activity 检查。
- **停止当前任务**：仍是显式取消操作。断线时只有远端确认后才能知道取消结果，不能把点击按钮当作已经停止。
- **结束远端会话**：会话菜单中的独立确认操作；终止当前会话的任务和待处理交互，保留历史、SSH 配置及工作区文件。已创建的分叉会话不随之结束。
- **关闭确认**：只有 adapter teardown 完成后才发布 closed。普通 closing 状态不能解除配置删除保护。确认结束后 worker/adapter 退出，私有终态证明和 journal 保留；后续查询由短生命周期、只读 helper 服务，不重新启动 Agent。
- **删除配置**：尚未确认 closed 的 durable owner 会阻止移除其 SSH profile、工作区或 owned worktree，避免丢失恢复入口。不能通过归档或删配置偷偷取消远端执行。

## 实现边界

Host facade、网络连接和远端执行进程分别位于：

- [Host facade](<../lib/durable-session.js>)：私有 locator、原生消息 admission、canonical event 落盘及公开状态投影。
- [可替换连接](<../lib/durable-link.js>)：SSH 重连、背压、operation 查询及 fencing。
- [启动 helper](<../lib/durable-launch.js>)：start-once 目录、不可变 worker 发布、Unix socket 转发和终态只读恢复。
- [远端 worker](<../lib/durable-worker.js>)、[broker](<../lib/durable-broker.js>)：唯一 AcpSession/SDK/adapter 所有者，持久事件、operation ledger 和待处理交互。
- [原生回合记录器](<../lib/remote-turn-recorder.js>)：只使用真实 lifecycle 与 Host 预先接纳的消息内容；不信任远端提供的 nativeContent，也不从显示摘要重建图片或用户消息。

### 幂等与恢复

启动使用独占目录和唯一 execution identity；目录已经存在时绝不另起 owner。operation admission 在调用 Agent 前写入并 fsync，记录稳定 opId、带密钥的参数摘要及结果。网络恢复先查询原 opId：已完成返回旧结果，pending 等待原执行，只有原 owner 明确 not_found 时才可重新提交同一 envelope。Host 重启不自动重建丢失的本地 RPC 队列。

事件先写入 Host journal，再推进 ACK 游标；重复事件去重，缺口或 epoch/binding 不匹配拒绝继续。浏览器的 SSH 状态快照不带事件序号，不写进 ACP journal，不伪造 stop 或 turn/end。HTTP 连接正常不代表 SSH 已连接。

同一 consumer 的重连保留 lease，避免 attached 回执丢失造成错误接管。显式新 Host 接管会 fence 旧 writer；旧 Host 自动重连不能夺回控制权。

权限和表单 deferred 保存在远端 owner 内。离线期间保持等待，不自动批准、拒绝或取消。operation journal 不记录表单原答案；用于去重的摘要为带 token 密钥的 HMAC，不是可枚举低熵答案的裸 hash。

### 消息同步与 SSH 连接

页面第一次连接某个会话时，如果 Host 到该 owner 的链路已经建立（附着只是本机的一次往返），最初的 1.5 秒内不显示「正在连接」或转圈；超过这个窗口才显示。链路尚未建立时（需要新建 SSH），第一次连接从第一毫秒起就显示「正在连接」。无论哪种情况，订阅的首帧到达之前输入框都保持锁定并说明原因：没有任何部分上报之前，既不绘制连接状态，也不放行发送。

浏览器到 Host 的 HTTP 订阅与 Host 到远端 owner 的 SSH 连接是两层独立状态。连接提示由 [connectionPresentation](../src/client/stream-view-model.js) 统一裁决，任何时刻只渲染一个 [ConnectionStatusBar](../src/client/connection-status.js)，位于输入区上方，不再同时在消息流尾部重复一行：自动重连/恢复中（含用户刚点击的重试）显示中性“连接已断开，正在重连”或“正在同步最新消息”，**不提供重试与取消按钮**；只有远端 transport 真正失败才显示“无法连接到远端”并提供唯一一个“重试连接”，原始 SSH 错误默认折叠在“查看详情”中，状态变化时自动收起；会话结束显示只读提示。恢复消息订阅不等于远端任务停止，也不会调用取消或重复提交。断线期间历史消息与真实 running 状态保留，输入框置灰禁用并以占位符说明“连接恢复后即可发送”。

订阅首帧之前使用独立的 120 秒 open timeout，不把 durable-owner 恢复时间误算成已连接心跳丢失。首帧之后，30 秒没有任何帧会从当前游标建立一个备用 `acpAttach`，同时保留 primary；只有备用订阅真正收到首帧才原子转移唯一写入权并关闭 primary，primary 恢复则取消备用订阅。备用订阅的迟到错误不能覆盖新 owner。这样可修复的单条 HTTP 流停滞采用 make-before-break，不产生可见断连；备用也无法建立或发生真实错误时，45 秒 watchdog 和既有恢复提示仍然保留。

HTTP `res.write(false)` 表示数据已经被接收，但写缓冲需要排空，不是断线。订阅按顺序等待 `drain`，不重复写已接收的帧；每个订阅的队列加 Node 写缓冲总预算为 64 MiB，持续 10 秒无法排空才释放该 HTTP 连接，保留远端执行和持久游标。权限撤销、Host dispose 和浏览器 detach 仍清理订阅及计时器。

### 附着不启动交互式 shell；最近使用的会话提前附着

启动 owner 的那一次（新建、重建、终态恢复）仍然经远端的交互式 shell（`/bin/bash -ic`）执行，所以 Agent 在用户自己的环境里启动：owner 内的 Agent 进程继承这一次 shell 导出的 PATH 等变量。shell 在被 node 替换之前，把自己解析到的 node 路径以一行 `[dsh-acp-launcher] <路径>` 写到 stderr，Host 把它记在该 owner 的记录里（`remoteExecution.nodePath`，不进入浏览器可见的状态）。之后的附着只做一件事——把 stdin/stdout 接到 owner 的 socket，不启动任何进程——所以直接执行这个 node，不再经过交互式 shell。该路径不存在、无法执行（远端 shell 返回 126/127）或版本低于 22 时，同一条链路立即改回交互式 shell，并记下这次解析到的路径。在升级前启动的 owner 没有记录，首次附着仍走 shell，并从此记下。实现在 [durable-launch.js](../lib/durable-launch.js)、[durable-link.js](../lib/durable-link.js)、[durable-session.js](../lib/durable-session.js)，测试见 [durable-attach-node.test.mjs](../tests/durable-attach-node.test.mjs)。

Host 就绪之后（应用加载完插件、路由都已注册），它在后台把最近使用的至多 **4** 个会话各自附着到已有的 owner（[pre-attach.js](../lib/pre-attach.js)），每台主机同时只建一条新链路，不同主机互不等待；这样随后打开其中任何一个都只是本机的一次往返。它只考虑记录里已有 owner 的会话：**从不启动 Agent**。已归档、已结束、被替换、workspace 已注销，或 owner 已知丢失的会话原样保留；预附着失败只写入 Host 日志（`Recent conversation not attached in advance`），不告诉页面。Host 释放时它随之停止。每个提前附着的会话在其主机上占用一条 SSH 链路和一个 helper 进程，即使之后从未打开——这是 4 这个上限的取舍。

## Host 防休眠边界

插件设置的「运行时防止系统休眠」默认开启。开关开启时，Host 在启动/重载后立即启动本机防休眠子进程，并**持续持有**，不依赖 session activity，也不因没有 turn、页面关闭或空闲会话释放。关闭后立即释放。macOS 使用 `caffeinate -i -m -s`（不创建 display assertion，不强制点亮屏幕）；Linux 使用 `systemd-inhibit --what=idle:sleep --mode=block`。锁屏、显示器睡眠不会释放该断言；Host 退出会立即终止子进程。配置持久化在插件 Config 的 `preventHostSleep`；开启期间可能增加耗电。

这不是远端保活：**合盖睡眠、拔掉电源后进入的强制睡眠、系统崩溃或用户手动睡眠**仍可能停止本机 Host 和 SSH link。远端 durable owner 不会因此取消任务，唤醒后按现有 locator 重连续接。防休眠断言在开关开启期间持续占用，属于用户明确选择的耗电行为；关闭开关即释放。

SSH 控制 snapshot 不递增 journal cursor；前端另用状态 revision 防止较早发起的历史分页或同游标操作返回覆盖较新的连接/权限状态。订阅诊断只保留有界 reason、协议 code 和当前连续重试次数，不存储消息、凭据或远端错误正文。

### 安全与资源

- token 仅在私有 Host store 和协议 stdin 内出现，不进入 argv、浏览器快照或普通日志。
- 默认信任用户主动连接的 SSH 服务器及其运行环境。依赖 runtime 及其祖先目录不再按 UID 或权限位设置额外白名单，允许管理员管理的挂载路径和共享依赖目录；只要求 runtime 是存在的目录，实际文件访问权限由系统决定。不会自动 chmod、chown 或增加确认弹窗。
- 无 TCP broker 端口；Unix socket 位于短路径私有目录。会话状态、worker 制品及 socket 的私有目录仍要求当前用户所有、0700，私有数据文件要求 0600，并保留 owner、symlink、内容完整性和身份校验。这些保护不代表能防御被信任服务器上的管理员或能够替换祖先目录的用户。
- worker 采用内容 hash 命名，完整写入/fsync 后原子发布；并发启动不能读到半个 bundle。
- 单帧上限 16 MiB。Host 未完成 RPC 最多 1024 个、参数总量最多 64 MiB；读事件有背压。
- 事件 journal 保留每个流式 delta，不合并事件、不改变 seq。新事件先追加到原始 NDJSON 热尾；达到 256 KiB 的旧段在下次写入前封存为独立 gzip 块，manifest 记录块级 seq/ts/字节索引。gzip 临时文件、manifest 和空热尾均按临时文件 + 原子 rename 发布；durable owner 保留逐事件 fsync 和失败关闭语义。热尾替换而非原地截断，流式 fork/attach 在首个 await 前固定原始段视图，滚动不会截断正在进行的回放。
- 历史分页从热尾或压缩块尾部倒读，内存偏移缓存包含段身份，布局变化时失效；密封块按 seq 范围跳过无关块，原始大文件仍按 256 KiB 倒读。损坏尾行和跨 chunk 的 Unicode 按完整行处理，manifest 已引用的缺块、CRC/长度错误则显式失败。升级前的大 NDJSON 在 resume 时切换为不可变基段并后台分块压缩，新事件同时写入独立热尾；删除会话会取消尚未完成的压缩。
- 每个 owner 默认普通 journal/state 预算 256 MiB，按实际保留的压缩块、原始热尾、operation/fork/state 字节计费，不再把已压缩历史永久按原始追加量累计；单帧和单条 canonical event 上限仍按解压前事件计算。terminal helper 按物理段总预算读取并逐块流式解压、逐事件校验，不用固定的全量解压总量拒绝合法压缩历史；零事件 terminal 保留可回放的可读空 journal。pending 参数与保留结果各 64 MiB、普通 operation 10000 个。停止类操作有独立预留额度，close 另保留独立槽位。
- 磁盘/持久化故障或不可恢复的超限会安全终止执行并报告 **unknown**，不是成功；即使普通额度耗尽也保留显式关闭能力。无法可靠保存终态证明的异常 owner 可能继续保留诊断服务，不能伪造可跨崩溃恢复的关闭回执。
- 无空闲 TTL 或自动永久历史清理。普通任务完成后 owner 仍可接收下一轮；不需要继续使用时应明确结束会话。终态日志及私有 socket 目录保留用于核实，不擅自删除用户数据。

## 不保证的情况

1. **远端机器重启、owner/adapter 被杀或崩溃**不等于本机断线；没有有效终态证明时报告 owner lost/unknown，不自动创建替代执行，也不宣称跨 owner 崩溃 exactly-once。
2. detached 进程不能对抗远端 `systemd-logind` 杀死整组登录进程的策略。需要 user service/linger 的环境必须另行明确配置；本实现不偷偷启用它们。
3. 本地恢复依赖原 DSH profile 的私有 locator 和日志；删除这些数据或换成空 profile 不能自动找回所有 owner。
4. 用户选择的服务器、其管理员以及运行环境属于可信边界；SSH 登录认证不等于同机多用户隔离。token 和私有文件检查不防御同用户恶意进程、管理员或能替换运行环境/祖先目录的用户。需要对抗这些威胁时，应由服务器提供独立账号、容器或隔离环境。
5. 未确认的 fork 保留远端 reservation，不凭超时猜测释放或重复 fork。需要根据已保存的 child identity 核实；明确结束父会话不会隐式终止 child。

## 验证证据及仍需验收

[真实进程恢复测试](<../tests/durable-recovery.test.mjs>) 使用真实 SDK 2.16.1、真实 detached worker、Unix socket、独立 Host/helper 进程，以及无网络模型调用的测试 adapter。覆盖断开 helper、两轮 SIGKILL Host、离线权限/form 恢复、丢失接纳/关闭回执、HMAC 去重、writer fencing、owner 丢失不重建、关闭后终态回放及 worker 真正退出。initialize/new/prompt/close 均只执行一次。

[broker 测试](<../tests/durable-broker.test.mjs>) 覆盖 fsync-before-invoke、慢订阅者、权限、额度与故障关闭，以及跨 gzip 块回放、回放中滚动、封存 fsync 失败和终态热尾封存；[rolling journal 测试](<../tests/rolling-ndjson.test.mjs>) 与 [Host 压缩存储测试](<../tests/acp-store-compression.test.mjs>) 覆盖逐字节往返、跨块分页、旧基段压缩、崩溃中间态、删除取消及 fork 原始段视图；[link 测试](<../tests/durable-link.test.mjs>) 覆盖背压、握手超时和 outbox；[facade 测试](<../tests/durable-session.test.mjs>) 覆盖 Host 重启及永久断线时的本地 shutdown；[浏览器状态测试](<../tests/client-durable-state.test.mjs>) 验证不跳事件游标、区分 HTTP/SSH 状态和只读历史。

上述自动化测试**不是目标服务器真实模型或 GUI 人工验收**。在发布/安装后，还应在目标服务器上验证断开网络与退出 DSH、审批等待、恢复后的事件顺序、远端登录策略及明确关闭后的进程回收。rc.20 开发期间另做了经授权的真实目标服务器 SSH 只读权限诊断，并用生产序列化 helper、`create:false` 和独立探测 identity 验证运行目录检查已通过；探测在找不到该虚拟 owner 时按预期退出，没有创建会话、修改远端目录权限/配置或调用真实模型。只读启动路径检查、构建、安装与 Git 版本发布仍不等于完成真实模型断网恢复验收。
