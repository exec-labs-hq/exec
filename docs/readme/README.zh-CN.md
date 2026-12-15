<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="GitHub stars" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="总下载量" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="最新发布" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="MIT 开源协议" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="欢迎提交 PR" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="支持平台：macOS Apple Silicon 与 Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <b>中文</b> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">语音优先的编程智能体桌面工作区。</h2>

<p align="center">
  开源原生 macOS 应用。接入你现有的 Claude Code、Codex、Pi、OpenCode 或 Antigravity CLI，可在任意应用中语音下达指令，在隔离的 Git worktree 中并行调度智能体蜂群，并与真实终端、内置浏览器、设计画布及视频编辑器协同工作。
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>下载 Exec</ins></a> &nbsp;·&nbsp; <a href="#安装"><ins>通过终端安装 →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="macOS 上的 Exec Desktop：实时语音通话悬浮胶囊、隔离的 Git worktree 会话，以及 Claude Code 在内置浏览器中完成验证" width="960" />
</p>

## 核心功能

<table>
<tr>
<td width="50%" valign="middle">

### 随处语音对话

在 Mac 任意应用中按住左 **Option** 键即可向智能体口述需求，再按左 **Command** 键进入免提模式。语音由 Exec 原生 Rust 音频引擎（`exec-audiod`）结合回声消除和 VAD 采集，回复直接语音播报。

[系统架构 →](../../docs/ARCHITECTURE.md) · [桌面端 →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="按住左 Option 触发 Exec 语音控制，智能体修改代码并通过浏览器验证" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 系统级技术听写

在任意编辑器、浏览器或终端中按住左 **Control** 键说话，Exec 会将清晰准确的技术文本直接输入到光标所在位置，所有语音与听写记录均保留在本地。

[桌面端 →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="按住左 Control 将语音听写直接输出到输入框光标处" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 多智能体并肩协作

在同一控制台中并行运行 Claude Code、Codex、Pi、OpenCode、Antigravity CLI、Cursor、Copilot 等工具。每项任务独享隔离的 Git worktree，互不覆盖彼此的修改。

[系统设计 →](../../docs/architecture/system.md) · [安全规范 →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="Claude Code、Codex 与 Pi 在各自隔离的 Git worktree 标签页中并行执行" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 智能体蜂群编排

把复杂任务交给主控智能体。它会通过 MCP 编排工具将工作拆分给不同架构的工作智能体（各自位于独立 worktree），实时跟踪状态并汇总结果给你。

[委派架构 →](../../docs/architecture/delegation/README.md) · [编排契约 →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="主控智能体将结账重构任务拆分给四个独立 worktree 中的工作智能体" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 个人机器人（Bots）

在代码仓库之外按定时计划或按需运行后台个人智能体。Bot 在后台自动执行检查与整理，并在需要你决策时通过独立会话汇报。

[Loops 与 Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="个人后台机器人独立执行收件箱分拣、站会汇总与发布检查" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas 设计画布

在对话旁边的无限可编程画布上直接设计界面。智能体可通过 24 个画布 MCP 工具创建与调整可编辑界面、截图验收、导入 `.fig` / `.pen` 文件，并导出整洁的 JSX 和 Tailwind 代码。

[设计系统 →](../../docs/architecture/design-system.md) · [外部 MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="左侧智能体对话与右侧 Exec Canvas 实时绘制的可编辑移动端界面并排视图" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 内置视频编辑器

在多轨时间轴旁停靠 AI 剪辑对话来制作产品视频与动态图形。用自然语言描述剪辑需求，让智能体编排片段、字幕和配乐，预览真实帧画面并一键导出。

[外部 MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Exec 多轨视频时间轴与实时预览窗口展示发布宣传片剪辑" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 智能体驱动的内置浏览器

智能体可以直接在内置浏览器中打开本地运行的应用，切换到手机等预设视口，并将任意 DOM 元素的样式与选择器拾取回对话中。

[MCP 契约 →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="内置浏览器在移动端视口下验证布局并高亮可拾取元素" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 原生 PTY 终端

在原生 PTY 终端标签页中运行交互式 CLI 工具和本地开发服务，并与托管智能体会话共享同一个 Git worktree 与工作文件。

[IPC 契约 →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="在共享同一 Git worktree 的原生 PTY 终端中运行 Codex CLI" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Markdown 计划看板

用直观看板跟踪仓库内的 Markdown 计划文件，清晰查看每个任务从规划中、开发中、审查中到已完成的推进状态。

[Loops 与 Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="以 Markdown 清单驱动的计划看板展示进行中、待审查与已完成列" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 本地记忆库

智能体可将项目与个人经验保存为纯 Markdown 笔记（`~/exec/memory/personal/`），支持快速本地检索，并在写入前先展示差异预览供你确认。

[记忆架构 →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="本地记忆视图展示可检索的工程经验与待审核记忆预览" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 自主目标循环（Loops）

配置周期性检查或长期目标循环，让智能体在独立 worktree 中持续排查、重试、跑测试并汇报，直到目标达成或需要你的介入。

[Loops 与 Plans →](../../docs/architecture/loops-and-plans.md) · [Loops 契约 →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Loops 控制台跟踪自动循环任务及 Achieved / Needs you 状态" width="100%" /></picture></a>
</td>
</tr>
</table>

**更多内置能力：**

- **[外部 MCP 服务](../../docs/contracts/external-mcp.md)：** 让 Cursor、Antigravity 或 Claude Code 通过标准 stdio MCP 直接调用 Exec Canvas 与视频工具——关闭时自动静默唤醒，支持按工作区授权。
- **[实时交互产物（Artifacts）](../../docs/architecture/intelligent-ui.md)：** 智能体可在对话旁渲染沙盒化交互式 HTML 报告、图表与仪表盘，并保留不可变版本历史。
- **[统一 MCP 工具中心](../../docs/contracts/mcp.md)：** 为所有受支持的编程智能体统一提供 `browser_*`、`computer_*`、`canvas_*`、`artifact_*`、`memory_*`、`loop_*` 工具。
- **[SSH 远程主机](../../docs/operations/ssh-hosts-ubuntu.md)：** 接入 Ubuntu 24.04 SSH 远程主机，在同一窗口中直接于代码所在机器上运行智能体。
- **[源码管理与多智能体代码审查](../../docs/contracts/source-control.md)：** 内联查看 Diff、发起多智能体协同审查、起草提交和 PR，无需切换应用。
- **[隐私与钥匙串安全](../../docs/architecture/security.md)：** 设置 `EXEC_OSS_MODE=true` 即可完全本地运行；密钥保存在 macOS 钥匙串中，日志自动脱敏，`DO_NOT_TRACK=1` 可强制关闭统计，问题反馈工具（**Settings &gt; Privacy &amp; Data &gt; Report a problem**）会在本地生成脱敏诊断包后再交由你确认上传。

---

## 支持的智能体

自带智能体工具——所有托管对话适配器、精选终端 CLI 以及兼容 ACP 的智能体均可同台使用。

<p>
  <a href="https://docs.anthropic.com/en/docs/claude-code/getting-started"><kbd><img src="../../docs/assets/harnesses/claude-code.png" alt="Claude Code" width="16" valign="middle" /> Claude Code</kbd></a> &nbsp;
  <a href="https://help.openai.com/en/articles/11096431"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="../../assets/harnesses/codex-dark.png" /><img src="../../assets/harnesses/codex.png" alt="Codex" width="16" valign="middle" /></picture> Codex</kbd></a> &nbsp;
  <a href="https://pi.dev/docs/latest/quickstart"><kbd><img src="../../assets/harnesses/pi.svg" alt="Pi" width="16" valign="middle" /> Pi</kbd></a> &nbsp;
  <a href="https://opencode.ai/docs/"><kbd><img src="../../docs/assets/harnesses/opencode.png" alt="OpenCode" width="16" valign="middle" /> OpenCode</kbd></a> &nbsp;
  <a href="https://antigravity.google/docs/getting-started?tab=cli"><kbd><img src="../../assets/harnesses/antigravity-cli.png" alt="Antigravity" width="16" valign="middle" /> Antigravity</kbd></a> &nbsp;
  <a href="https://docs.cursor.com/en/cli/overview"><kbd><img src="../../docs/assets/harnesses/cursor.png" alt="Cursor" width="16" valign="middle" /> Cursor</kbd></a> &nbsp;
  <a href="https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="../../assets/harnesses/copilot-dark.png" /><img src="../../assets/harnesses/copilot.png" alt="GitHub Copilot" width="16" valign="middle" /></picture> GitHub Copilot</kbd></a> &nbsp;
  <a href="https://docs.x.ai/build/overview"><kbd><picture><source media="(prefers-color-scheme: dark)" srcset="../../assets/harnesses/grok-build-dark.svg" /><img src="../../assets/harnesses/grok-build.svg" alt="Grok Build" width="16" valign="middle" /></picture> Grok Build</kbd></a> &nbsp;
  <a href="https://www.kimi.com/code/docs/kimi-code-cli/guides/getting-started.html"><kbd><img src="../../docs/assets/harnesses/kimi-code.png" alt="Kimi Code" width="16" valign="middle" /> Kimi Code</kbd></a> &nbsp;
  <a href="https://hermes-agent.nousresearch.com/docs/user-guide/cli"><kbd><img src="../../docs/assets/harnesses/hermes.png" alt="Hermes" width="16" valign="middle" /> Hermes</kbd></a> &nbsp;
  <a href="https://dev.meta.ai/docs/muse-code"><kbd><img src="../../assets/harnesses/muse-code.png" alt="Muse Code" width="16" valign="middle" /> Muse Code</kbd></a> &nbsp;
  <a href="https://omp.sh"><kbd><img src="../../assets/harnesses/omp.svg" alt="OMP" width="16" valign="middle" /> OMP</kbd></a> &nbsp;
  <a href="https://github.com/QwenLM/qwen-code"><kbd><img src="../../assets/harnesses/qwen-code.png" alt="Qwen Code" width="16" valign="middle" /> Qwen Code</kbd></a> &nbsp;
  <a href="https://github.com/mistralai/mistral-vibe"><kbd><img src="../../assets/harnesses/mistral-vibe.png" alt="Mistral Vibe" width="16" valign="middle" /> Mistral Vibe</kbd></a> &nbsp;
  <a href="https://docs.factory.ai/cli/getting-started/quickstart"><kbd><img src="../../assets/harnesses/droid.svg" alt="Droid" width="16" valign="middle" /> Droid</kbd></a> &nbsp;
  <kbd><img src="../../docs/assets/harnesses/prime-agent.png" alt="Prime Agent" width="16" valign="middle" /> Prime Agent</kbd> &nbsp;
  <kbd>+ 任意 ACP / CLI 智能体</kbd>
</p>

---

## 安装

### macOS — Apple Silicon 与 Intel

推荐通过终端一键安装（自动识别 `arm64` 或 `x86_64` 架构、下载最新镜像、安装到 `/Applications/Exec.app` 并启动）：

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

_或手动下载安装包：_

- **[前往 execlabs.tech 下载](https://execlabs.tech/desktop)**
- 直接下载 DMG：[macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [全部版本](https://github.com/exec-labs-hq/exec/releases/latest)

> **手动下载 DMG 提示：** Exec 暂未进行 Apple 公证。建议直接使用上方终端命令安装，或在将 `Exec.app` 拖入应用程序目录后执行 `xattr -dr com.apple.quarantine /Applications/Exec.app`（或在 **系统设置 → 隐私与安全性** 中点击 **仍要打开**）。后续更新可在应用内自动完成。

---

## 工作原理

```mermaid
flowchart LR
    UI["Console UI<br/>React"] <-->|typed IPC| Host["Desktop host<br/>Rust, Tauri"]
    Host -->|supervises| Core["Harness host<br/>Node"]
    Host -->|supervises| Audio["Audio engine<br/>Rust"]
    Host -->|supervises| Other["Canvas host, memory daemon,<br/>MCP hub"]
    Core <-->|JSON-RPC, ACP| Agents["Claude Code, Codex,<br/>Pi, OpenCode, ..."]
    Agents <-->|MCP| Other
    Host <-.->|optional| API["Cloud API<br/>Go"]
```

- **UI 层** 为不可信渲染层，只通过强类型 IPC 与宿主通信。
- **Rust 桌面宿主**（`apps/desktop/src-tauri`）掌控状态、macOS 钥匙串密钥、权限以及所有子进程生命周期。
- **Harness host**（`packages/core`）将各类供应商 CLI 与 ACP 协议统一成单一事件流。
- **MCP hub** 让智能体以安全工具（`browser_*`、`computer_*`、`canvas_*`、`artifact_*`、`memory_*`、`loop_*`）回调 Exec。
- **云端 API**（`services/api`）完全可选；设置 `EXEC_OSS_MODE=true` 即可全本地运行。

### 仓库结构

| 路径 | 说明 |
| :--- | :--- |
| `apps/desktop/ui` | 桌面端 React 控制台前端（按功能划分在 `features/` 下） |
| `apps/desktop/src-tauri` | Rust 桌面宿主与内部 crates（领域模型、守护进程、MCP hub、记忆引擎） |
| `apps/desktop/native` | 媒体与通知相关的 Swift 原生助手 |
| `packages/core` | Harness host、智能体适配器、MCP 中继与语音输入运行时 |
| `packages/engine` | `exec-audiod`，低延迟 Rust 音频引擎（CoreAudio、AEC、VAD） |
| `packages/studio` | Exec Canvas 图形引擎与无头服务 |
| `packages/editor` | 视频编辑器模型、时间轴编译器与动效套件 |
| `services/api` | 可选云端 API（Go + Postgres） |
| `docs` | 架构说明与接口契约 — 从 [`docs/INDEX.md`](../../docs/INDEX.md) 开始 |

---

## 本地开发

需要 macOS、Node.js 20+、Rust stable、Go 1.26+、Docker，以及 `brew install cmake meson ninja pkg-config`。

```bash
make install            # 安装工作区依赖
cp .env.example .env    # 设置 EXEC_OSS_MODE=true 即可免账号本地运行
make engine             # 构建原生音频引擎 (exec-audiod)
make dev                # 启动 Postgres、API、Vite 与桌面应用
```

执行 `make help` 查看所有命令；提交 Pull Request 前请运行完整验证：

```bash
bash scripts/agents/agent-verify
```

更多工程约定请参阅 [CONTRIBUTING.md](../../CONTRIBUTING.md) 与 [`AGENTS.md`](../../AGENTS.md)。

---

## 社区与支持

- **问题反馈与需求建议：** 在 **[GitHub Issues](https://github.com/exec-labs-hq/exec/issues)** 提交（或通过应用内 **Settings → Privacy &amp; Data → Report a problem** 导出脱敏诊断压缩包）。
- **安全漏洞披露：** 请参阅 [SECURITY.md](../../SECURITY.md)。
- **支持项目：** 欢迎点击右上角 **[Star](https://github.com/exec-labs-hq/exec)** 关注我们的持续更新。

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Exec 贡献者" />
</a>

## 开源协议

Exec 基于 [MIT License](../../LICENSE) 开源发布。
