# AGENTS.md

给在这个仓库里工作的 agent。**所有者的规则**是必须遵守的；**既有惯例**是从仓库历史里核对出来的做法，除非另有交代，照做。构建与安装的命令见 [README](<README.md>) 的「开发与安装」。

## 所有者的规则

### 远端与分支：标准分支开发

- `origin` 是所有者的仓库：`git@github.com:wujiaming88/dsh-remote-ssh.git`。
- **`main` 是唯一的长期分支，始终可发布。** 同一个工作区同一时间只有一个还在进行的特性分支；不要在本机堆叠多个未合并的特性分支，也不从旧特性分支继续起新分支。
- **每个任务都从最新的 `main` 起一个短命分支**，开始前先切回 main、快进并确认工作树干净：

  ```bash
  git fetch origin --tags
  git switch main
  git pull --ff-only origin main
  git switch -c <type>/<name> origin/main
  ```

- 后续改动依赖前一个还没合并的改动时，等它经 PR 合入 `main` 后再从新的 `main` 起分支；不要再把分支叠在前一个分支上。
- **合并后立刻收尾**：PR 用 merge commit 合入后，切回并快进 `main`，删除这个本地和远端分支（`git branch -d …`、`git push origin --delete …`）。不要留下已合并的特性分支，也不要在同一个工作区同时保留几个待发布分支。

### 推送、安装、打 tag、开 PR

- 只在所有者要求时做。没要求，就做到本地提交为止。
- **并入 `main` 必须先开 PR，再用合并提交合并。** 不允许在本地直接合并后推送 `main`，即使所有者要求了「推送 + 合并」也要先开 PR。
- **tag 只从合并后的 `main` 上打。** 先完成 PR 合并，切回 `main` 并 `git pull --ff-only`；在 `main` 上那个合并版本的提交上打带说明的 tag，再推 tag。不在特性分支的提交上打 tag；打 tag 时当前签出的分支必须是 `main`，`git rev-parse HEAD` 要与 `origin/main` 相同。
- **本地默认运行 `origin/main` 的最新 tag，不是某个特性分支的 head。** 每次发布（tag 推送到 origin）后：切回 main 并快进，从该 tag 的树重新打包安装（不是从工作树）；核对已安装版本和文件与该 tag 一致。平时工作树停在 main。
- **迭代过程中可以临时安装特性分支的构建。** 未合并分支的临时版本只用于该次迭代的验证：不打 tag，不写成已发布的 CHANGELOG 节，PR 里要写清验的是哪个临时构建。分支合并发布后，立即切回 main 安装最新 tag 的构建，覆盖临时安装；不要把本地长期留在特性分支构建上。
- 不确定是否安装或重启时先问。

### 界面

- **Renders nothing until a provider reports.** 数据没到、读取失败、或无法确认它是完整的，就不渲染：不显示半截，不显示推测出来的值。
- **Missing capabilities are omitted, never synthesized.** agent 没有上报的 bytes、增删行数、耗时、进度等，一律不生成。

### 测试与覆盖率

- **行覆盖率不低于 98%。** 每个源码文件的行覆盖率都不低于 98%。
- **变更行单测覆盖率不低于 98%。** 每次改动中新增或修改的行，单测行覆盖率不低于 98%。

## 既有惯例

### 提交与 PR

- 提交说明用英文，前缀 `feat:` / `fix:` / `perf:` / `docs:`，可带 scope，如 `fix(client): …`。
- PR 用 merge commit 合并，不 squash。
- PR 的 base 始终是 `main`；不叠分支（依赖尚未合并的改动时，先等它合入，再从新的 `main` 起分支）。

### 版本与 CHANGELOG

- 一组要发布的改动是一个版本：`CHANGELOG.md` 顶部新起一节，`package.json` 的版本随之加一。
- 每一节写清：症状（带真实的文案和数据）、取舍及其理由、在真实数据上的核对、测试数，以及**没有确认的事情**。PR 与 tag 的标题取这一节的标题。

### tag

- 带说明的 tag，打在 `main` 上合并那个版本的提交上。标题是 `v<版本> — <CHANGELOG 标题>`；正文以 `Base: <上一个 tag 的版本>` 和测试数开头。创建后推到 `origin`。

### 验证

- **全量只跑一次。** 子代理只跑与自己改动直接相关的定向测试，不各自跑全量；主会话在所有改动整合后运行一次 `npm run test:full`。全量发现问题后，先修复并重跑失败文件及相关定向用例；只有修复扩大了共享影响面时才再跑全量，并说明原因。报告要区分全量通过与修复后的定向复验，不能把未经全量的最终树说成全量通过。
- 全量默认以 4 个测试文件并发执行（`npm run test:full`）；怀疑共享资源竞态时用 `npm run test:full:serial` 对照，不为每个分支重复全量。
- **全量测试不得有跳过的测试。** 需要真实主机的测试也要运行：运行时用 `DSH_REAL_HOST`（一条 SSH 配置的 JSON）和 `DSH_REAL_AGENT` 指定主机与 Agent，取值用本机已配置的开发机；结果里 `skipped` 必须是 0。
- **真机测试默认只跑 Claude 和 Codex，并且并行。** `DSH_REAL_AGENTS` 不设置时按 `claude,codex` 运行；不同 Agent 的真机测试各持一把锁、同时运行（`tests/helpers/real-host-lock.mjs`）。改动涉及所有 Agent 共用的代码（`lib/acp*.js`、`lib/durable-*.js`、远端 bootstrap）或某个 Agent 的适配时，以及发布包含这类改动的版本之前，设 `DSH_REAL_AGENTS=claude,codex,pi,traecli,hermes` 跑全部五个，并同时设 `DSH_REAL_HOST_LOCK=host`（五个 Agent 同时在一台主机上运行会超出时限，这次要逐个运行）。不涉及这些的版本，以默认的全量作为发布检查。
- **`DSH_REAL_AGENTS` 只控制多 Agent 的循环测试文件；单 Agent 的真机测试看 `DSH_REAL_AGENT`。** 两者都没设时，单 Agent 文件会取自己的默认（latency-budgets / real-host-rebuild 是 traecli，side-chat 是 pi），不是 Claude 和 Codex。走默认的 Claude/Codex 全量门禁时显式设 `DSH_REAL_AGENT=claude`（`DSH_REAL_AGENTS` 仍不设置 → 循环文件 Claude + Codex）；全五 Agent 时才设置 `DSH_REAL_AGENTS=...`。
- 验证了什么、没验证什么，照实写。在 GUI 里没有看到的，不写成看到了。
