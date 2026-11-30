# Kerberos 凭据自动维护

## 机制与所有权

本插件的 Kerberos SSH 在本机启动 OpenSSH，使用本机默认凭据缓存中的 TGT 获取服务票据，再通过 `gssapi-with-mic` 认证。当前没有启用 `GSSAPIDelegateCredentials`，所以 devbox 不需要保存或续期本机 TGT，也不需要分别安装定时任务。

自动维护因此属于 **Host 运行设置**，与“运行时防止系统休眠”同级，对所有 Kerberos connection profiles 共用，不绑定主机名、realm、用户名或远端脚本。开关默认关闭。

已建立 SSH 连接不会因为 TGT 后续过期而自动失效；刷新主要服务新建连接、ACP 启动、durable attach 与断线重连。

## 支持边界

首版仅支持 **macOS 系统 Heimdal**：

- `/usr/bin/klist --json -f`
- `/usr/bin/kinit --renew`
- `/usr/bin/kinit --keychain --renewable <默认 principal>`

其他 Host 平台显示 `unsupported`，不执行未经实测的 MIT/Windows 命令。远端 Linux devbox 不受此限制，只要本机 macOS 能完成 GSSAPI 认证即可。

## 一次性 bootstrap

插件不收集、传输或持久化 Kerberos 密码，也不假装能绕过认证。首次没有可用凭据、票据不可续期、renew 窗口耗尽或 Keychain 没有可用条目时，状态为 `authentication_required`。

macOS 用户可在终端交互式完成一次 bootstrap（必要时附上自己的 principal）：

```bash
kinit --keychain --renewable
```

密码只交给系统 `kinit`；是否保存到 macOS Keychain 由系统 Keychain 机制管理，插件不接触密码。之后管理器可以优先无密码 renew，或在符合下述条件时尝试已有 Keychain 条目。

不硬编码 1 天/7 天 lifetime；renewable 与实际期限由本机配置和 KDC 策略决定。

## 触发与状态机

- Host 启动时异步检查，不阻塞插件激活。
- 启用 Kerberos profile 管理时，每 60 秒检查一次，timer `unref()`。
- 每个 Kerberos SSH spawn 前共享同一个 single-flight 预检，包括普通命令、probe/prepare、ACP start、cold metadata、durable 首连与每次重连。
- key profile、开关关闭、无 Kerberos profile 或不支持的平台均不执行维护命令。
- 凭据有效期超过 5 分钟且状态仍新鲜时，SSH 预检不重复启动 `klist`。
- 距过期不足 5 分钟时：未过期 renewable TGT 先 `kinit --renew`；不可续期、已过期或明确 renew 不可用时，macOS 尝试已有 Keychain。
- 未知 KDC/工具/超时错误不立即发起第二次获取，按 60 秒至 5 分钟退避。
- 任何 mutation 后重新检查：默认 principal 不变、本 realm TGT 有效、至少剩余 60 秒且过期时间确实推进，才记录 `lastRefreshedAt` 与刷新方法。零退出码本身不算成功。

状态公开字段只包含开关、平台/阶段、凭据有效性、过期与检查/刷新时间、错误码和退避时间。principal、cache 名称、原始 stdout/stderr、命令输出与环境不会进入公开状态或日志。

## 失败与取消语义

Kerberos 管理器是辅助优化，OpenSSH 仍是认证裁决者：

- 刷新失败但现有票据仍可用时，保留真实错误，同时允许原 `BatchMode=yes` GSSAPI 流程继续。
- 工具缺失、状态格式异常、KDC 不可达等辅助错误不会替代或掩盖原有 SSH 错误。
- `authentication_required` 是用户行动状态，不回滚已经成功保存的开关。
- 单个 SSH 调用取消只取消自己的等待，不杀掉其他调用共享的刷新。
- 关闭开关或 Host 卸载会停止 timer、取消管理器拥有的子进程并使迟到提交失效。

不启动交互密码读取：子进程 stdin 关闭、无 shell、脱离 controlling terminal，stdout/stderr 有界，检查/修改分别超时。

## 为什么不用 launchd

本能力服务 DSH 新建 SSH 连接。Host 启动、定时器和 SSH 前检查已经覆盖 DSH 运行、重启及睡眠唤醒后的需求，不需要修改用户 LaunchAgents，也不绑定公司域名或编写宿主机 plist。

DSH 完全关闭期间不会刷新；此时也不会产生新的 DSH SSH。下次启动会立即检查。如果需要在 DSH 之外长期维护 git 等程序的票据，应另行选择操作系统级调度，这不是本开关假称覆盖的范围。

“防止系统休眠”与“Kerberos 自动刷新”是独立能力：前者影响电源，后者不承诺阻止睡眠。

## 验证

- 自动化：**1158/1158**；变更可执行行覆盖：**594/594（100%）**。
- 真实生产管理器在本机完成 `klist → kinit --renew → klist`，确认过期时间推进且 principal/状态验证通过。
- 续期后以 `BatchMode=yes`、`PreferredAuthentications=gssapi-with-mic`、禁止 credential delegation 分别连接 `devbox`、`devbox2`、`devbox_sg`，三者均成功。
- Host/SSH/client 集成不等于浏览器视觉验收；设置页的实际视觉与交互仍需在 GUI 中确认。
