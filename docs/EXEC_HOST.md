# 执行主机（Execution host，实验性）

**执行主机不是插件的一部分。** 它来自 DSH 0.3 自带的 `@deepseek-ai/dsh-client-ui-exec-host` bundle 与它插入的四行包：在 DSH 原生「新会话」里，把输入框右侧的主机选项从「本机」选成一台远端主机，之后的读取、搜索、编辑与运行命令都在那台主机的目录里执行；模型、会话、日志和界面仍然在本地。

它与插件自己的远端会话是两件不同的事：

| | 插件的远端会话 | 执行主机 |
|---|---|---|
| 模型与 Agent 循环 | 远端主机上的 Claude Code / Codex / Pi / TRAE CLI / Hermes | 本机的 DSH Agent（本机的模型） |
| 会话与日志 | 插件自己的记录，DSH 会话里只有 turn 的起止 | 普通的本机 DSH 会话 |
| 文件与命令在哪里执行 | 远端主机 | 远端主机（由 DSH 的执行主机协议） |
| 入口 | 远端工作区 → 新会话 | 本机工作区的原生新会话 → 主机选项 |

插件不为它写代码，也不接管它的会话页。本文记录的是**启用的方法**、**在 0.3.0-rc.2 桌面版上试出来的一个应用问题与绕过**，以及在 devbox 上的实测结果。

## 试过之后才写在这里的

### 前提

- DSH 0.3.0-rc.2 桌面版（应用运行时是 Electron 44.11.5 自带的 Node 24.22.3）。**执行主机在桌面版上有一个 V8 序列化不兼容的问题，见下一节**；服务端的 `dsh` 命令行运行时没有在桌面版之外验证过。
- `~/.ssh/config` 里有一个**具体的** `Host` 别名（如 `devbox`）；用户、密钥、跳板机、GSSAPI 设置沿用该配置。禁止交互输入的 SSH 登录必须能用（`BatchMode=yes`、`StrictHostKeyChecking=yes`）；主机密钥要在用户的 known_hosts（或 DSH 的 `state/exec-host-ssh/known_hosts`）里。插件连接配置里的名字（如 `devbox-krb`）不在 SSH 配置里时不能用。
- 远端是 Linux（POSIX、bash）；用户的 `~/.cache` 可写；能访问 nodejs.org 或 npmmirror 与 npm registry（或按 `dsh-exec-host-ssh` 的 `bootstrap.node.file` / `bootstrap.ripgrep.file` 提供离线文件）、或配置 `ssh.node` 指向一台符合条件的 Node。
- 受限模式下运行命令需要远端有 `bwrap`（没有时文件读写与搜索仍可用，`bash` 在 `read-only` / `workspace-write` 下报 `SANDBOX_UNAVAILABLE`，不会降级成不受限运行）。
- 第一次连接会在远端 `~/.cache/dsh/daemon/` 准备受管的 Node 24.22.3（约 138 MB）、`daemon-1.js`（约 333 KB）与 ripgrep（约 5.5 MB），并联网下载。**这是对远端的状态变更，要事先知道。**

### 已知问题：桌面版的 V8 序列化格式不兼容（应用的问题）

执行主机的协议用 `node:v8` 的 `serialize` / `deserialize` 收发帧（`dsh-exec-host/src/protocol.ts`）。V8 的序列化格式在不同构建之间不兼容：

- 桌面版的 Host 运行在 Electron 的 Node 里：Node `24.22.3`、V8 `15.2.124.45-electron.0`，`v8.serialize` 的首字节是 `0xff, 0x10`（格式 **16**）。
- 远端准备好的官方 Node `24.22.3`：V8 `13.6.233.17-node.63`，首字节 `0xff, 0x0f`（格式 **15**）。
- 守护进程拒绝宿主发去的帧：`Unable to deserialize cloned data due to invalid or unsupported version`；界面里的结果是目录浏览器显示「无法连接 devbox」。
- 官方 Node 26 也是格式 15；只有 Node 27 的测试版是格式 16，但它不满足 daemon 对 Node 版本的要求（`^24.22.3 || >=26.13.1` 不认预发布版本），不能用。

**绕过（下面文档里的配置以它为例）**：让远端的「Node」换成一份与桌面版**同一版本**的 Electron，以 Node 模式运行：

```bash
# 在远端主机上，目录可自选
D=$HOME/.cache/dsh/electron-44.11.5; mkdir -p "$D"; cd "$D"
curl -O https://cdn.npmmirror.com/binaries/electron/44.11.5/electron-v44.11.5-linux-x64.zip
unzip -q electron-v44.11.5-linux-x64.zip && chmod +x electron
cat > node-wrapper <<'EOF'
#!/bin/sh
ELECTRON_RUN_AS_NODE=1 exec "$HOME/.cache/dsh/electron-44.11.5/electron" "$@"
EOF
chmod +x node-wrapper
./node-wrapper -e 'console.log(process.versions.node, process.versions.v8)'
# 应打印 24.22.3 15.2.124.45-electron.0
```

然后在 profile 的补丁里把 `ssh.node` 指向这个 `node-wrapper`（见下）。它报告 Node 24.22.3、V8 15.2、格式 16，与宿主一致。一次真实握手返回了 `platform: linux`、`sandbox: { runners: ["bwrap"], enforcement: "full" }`。

代价与注意：

- 远端多了一份 Electron（本机装的是 **401 MB**）和一份包装脚本。
- **Electron 的版本要与桌面版一致**（此次是 44.11.5）；应用升级后再确认 V8 的格式是否仍相同（`/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness -e "console.log(process.versions.v8); const v8=require('node:v8'); console.log([...v8.serialize({a:1})].slice(0,2))"`，用应用自己的二进制跑）。
- 这是绕过，不是修复：正确的修法在应用一侧（换掉 `node:v8` 序列化，或随应用带一份 V8 匹配的运行时）。应当上报给 DSH。
- 应用修复后删掉 `ssh.node` 这一行即可。

### 启用步骤

在目标 profile（桌面版是 `~/.dsh/profiles/desktop`）改两个文件，**先备份**：

1. `package.json` 的 `dsh.profile.bundles` 数组里加一行：

   ```json
   "@deepseek-ai/dsh-client-ui-exec-host"
   ```

   这个 bundle 插入四行：`exec-host`（注册表与守护进程连接）、`exec-host-ssh-config`（从 OpenSSH 配置为每个具体 Host 别名建一个执行主机）、`tool-exec-host`（把绑定执行主机的工具路由过去）、`client-ui-exec-host`（新会话的主机选项、目录浏览器、会话面板的「环境」行）。`tool-exec-host` 默认 `allowHostSwitch: false`：模型没有 `list_host` / `change_host`，由人在选项里选。

2. `cordis.patch.yml` 末尾加（只列想用的主机；不写 `hosts` 会把 `~/.ssh/config` 里的每个具体别名都注册出来）：

   ```yaml
   - id: exec-host-ssh-config
     config:
       hosts: [devbox]
       ssh:
         node: /home/wujiaming.ai/.cache/dsh/electron-44.11.5/node-wrapper
   - id: exec-host
     config:
       connectTimeoutMs: 180000
   ```

   - `ssh.node` 是上一节的绕过；应用修复后删掉这一行，走应用准备的受管 Node 24.22.3。
   - `connectTimeoutMs` 的默认值是 60000。首次连接的准备（下载 138 MB 的 Node、上传守护进程与 ripgrep）可能超过 60 秒；实测在 60 秒时限到期时报「无法连接 devbox」，远端只来得及装完受管 Node、守护进程与 ripgrep。把时限提高到 180000 并重启后，准备已经被缓存复用，但连接仍然因为下一节的 V8 不兼容失败；绕过之后才连上。
   - 主机之间设置不同时（例如某一台要指定已有的 Node），给那一台单独插一行 `@deepseek-ai/dsh-exec-host-ssh`（`host`、`node` 等），或在 `ssh.node` 里统一配置。

3. 重启 DSH。

要退回：删掉这两处，重启。

## 用法

1. 在任意**本机工作区**点原生「新会话」。输入框右侧的主机选项默认显示「本机」；点开是「本机」和注册的执行主机（上面只列了 `devbox`）。
2. 选一台主机 → 打开应用自己的「选择工作区目录」：起点是远端主目录（本机是 `/data00/home/wujiaming.ai`），可以用面包屑、输入路径、显示隐藏文件。点「打开」记录当前目录；「取消」不改变选择。
3. 会话面板「环境」一行显示 `devbox · <目录>`，输入框右侧也显示主机与目录。
4. 发消息。第一次连接会慢（见上）；之后工具调用在那台主机的目录里执行。
5. 想回本机：在同一个选项里选「本机」。

界面里**不会**变的东西：文件树、终端、diff 仍然显示本机的项目；会话列表里它就是一个普通的本机会话（属于你新建它时所在的那个工作区）。工具结果里的路径是远端路径，不带主机名。

### 哪些工具会去远端

`host: 'bound'` 的内置工具：`read`、`read_image`、`write`、`edit`、`apply_patch`、`glob`、`grep`、`bash`、`run_code`（PTC 根）。

始终在本机：`ask_user_question`、`todo`、`web_search` / `web_fetch`、`skill`、`subagent`、`workflow`、`jobs` 查询、会话查询/控制、`list_host`。
没有声明执行主机的工具（`pwsh`、终端、`str_replace_editor` 等）在选了远端主机时会以 `HOST_UNSUPPORTED` 失败。
实测观察到，DSH 的 timeline 工具（`timeline_*`）在选择了执行主机后也会失败：它只支持本机（`tool "timeline_tree" runs only on the local host, but this call targets host "ssh-devbox"`）。

### 沙箱与权限

- 会话的权限模式（如「工作区内修改」= `workspace-write`）同样作用于远端：文件写入限于所选的目录；**平台临时目录（如 `/tmp`）在这个模式下可写**（系统提示原文「Some platform temporary areas may also be writable.」），所以 `/tmp` 的写成功不是越界。实测写家目录被拒绝（`workspace-write` 文件访问被拒绝），文件没有创建。
- 审批仍在本机做；`sandbox_permissions` 升权走本机的审批。
- 受限的 `bash` 在远端用 `bwrap` 运行；没有 `bwrap` 时拒绝而不是裸跑。
- 这是文件围栏，不是内核级边界：`danger-full-access` 无约束。

### Kerberos

官方 SSH 提供方调用的 `ssh` 沿用你 SSH 配置里的 GSSAPI 设置；有效的 TGT 下，`BatchMode=yes` + 严格主机密钥可以登录（在 devbox 上实测成功，并在 README 的前提一节所描述的同一台主机上跑通了工具）。
但官方通道**不会触发**插件自己的 Kerberos 续期钩子：TGT 过期后要重新 `kinit`。TGT 过期时的行为没有实测。

### 实测记录（2026-12-15，devbox）

- 准备：`~/.cache/dsh/daemon/node/24.22.3-linux-x64-<hash>/node` 126,891,984 字节（目录 138 MB）、`daemon-1.js` 332,744 字节（SHA-256 与本地一致）、`rg-1.18.0-linux-x64` 5,728,032 字节；Electron 目录 401 MB。
- 新会话选 `devbox` → 目录浏览器列出 `/data00/home/wujiaming.ai` → 打开「显示隐藏文件」→ 选 `.dsh-exec-host-trial` → 打开。会话的环境一行显示 `devbox · /data00/home/wujiaming.ai/.dsh-exec-host-trial`。
- 工具（模型的 system prompt 里写着 `Current working directory: /data00/home/wujiaming.ai/.dsh-exec-host-trial`、`Current DSH file policy: workspace-write`）：

| 步骤 | 结果 |
|---|---|
| bash `uname -m` / `pwd` | `x86_64` / `/data00/home/wujiaming.ai/.dsh-exec-host-trial` |
| read `hello.txt` | `hello from devbox` |
| glob | `./hello.txt`、`./sub/notes.txt` |
| grep `beta` | `./sub/notes.txt` 第 2 行 |
| edit `hello` → `hi` | 成功；`hello.txt` 变为 `hi from devbox`（SSH 核对） |
| write `/tmp/dsh-exec-host-outside.txt` | 成功（平台临时目录可写，策略允许）；测试后已删 |
| write `~/.dsh-exec-host-outside-check.txt` | 被拒绝，文件未创建（SSH 核对） |

- 切到别的会话再切回：环境行仍显示 `devbox`（选择持久化）。
- 第一次连接的时间：默认 60 秒时限内没完成（超时）；提高时限并重启后仍因 V8 不兼容失败；换成 Electron 当 Node、再次重启后，缓存已备好，从点选到目录列表出现约 7 秒（含界面；点完后间隔 7 秒截的图已经列出目录）。

### 没验证的事情

- 选中执行主机后切回「本机」再跑工具、分叉后选择是否保留；
- TGT 过期后的报错与恢复、`bwrap` 的实际约束范围、大输出、长任务与中断；
- devbox 以外的其它主机；
- 官方 `dsh` 命令行运行时（不带 Electron 的 Node）下是否不存在这个问题（本文只测了桌面版）。

### 其它观察

- 一次连接超时之后，该主机在应用内存里的连接会保持失败状态（再选它很快失败、不再发起 SSH），重启 DSH 才能重新连接；提高 `connectTimeoutMs` 并重启之后成功。
- 生效的 profile 配置里 `~/.dsh/profiles/desktop/cordis.patch.yml` 的修改在安装插件时也会被读取/清理，改前先备份。

## 不是这个插件要做的

- 插件自己的执行主机提供方（用插件的连接配置、Kerberos 自动续期，把远端工作区和 DSH 会话直接对上）是另一项 M–L 工程，还没做。
- 把执行主机接进插件的「远端工作区 → 新会话」入口也没有做。
