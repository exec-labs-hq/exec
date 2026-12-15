<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="GitHub stars" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="累計ダウンロード数" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="最新リリース" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="ライセンス: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PR 歓迎" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="対応プラットフォーム: macOS Apple Silicon および Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <b>日本語</b> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">コーディングエージェントのための音声ファーストなデスクトップ環境。</h2>

<p align="center">
  オープンソースのネイティブ macOS アプリ。お手持ちの Claude Code、Codex、Pi、OpenCode、Antigravity CLI をそのまま活用し、Mac 上のどのアプリからでも話しかけられます。隔離された Git worktree 上でスウォームを並列実行し、ターミナル、ブラウザ、デザインキャンバス、動画エディタと連携して開発できます。
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Exec をダウンロード</ins></a> &nbsp;·&nbsp; <a href="#インストール"><ins>ターミナルでインストール →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="macOS 上の Exec Desktop：音声通話ピル、隔離された Git worktree スレッド、ブラウザ検証を完了した Claude Code" width="960" />
</p>

## 主な機能

<table>
<tr>
<td width="50%" valign="middle">

### どのアプリからでも音声操作

Mac 上のどこにいても左 **Option** キーを長押ししてエージェントに話しかけられます。左 **Command** キーを加えるとハンズフリーモードに切り替わります。ネイティブ Rust 音声エンジン（`exec-audiod`）がエコーキャンセルと VAD で音声を取り込み、回答も音声で返します。

[アーキテクチャ →](../../docs/ARCHITECTURE.md) · [デスクトップ →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="左 Option で音声通話ピルを起動し、エージェントが修正とブラウザ確認を行う様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### システム全体での音声入力

エディタ、ブラウザ、ターミナルのどこでも左 **Control** キーを押しながら話すだけ。技術用語も正確に変換してカーソル位置に直接入力し、履歴はローカルに保存されます。

[デスクトップ →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="左 Control キーで入力欄のカーソル位置へ直接音声入力する様子" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### あらゆるエージェントを並列に

Claude Code、Codex、Pi、OpenCode、Antigravity CLI、Cursor、Copilot などを 1 つのコンソールで同時に実行。各タスクには専用の Git worktree が割り当てられるため、編集が衝突しません。

[システム設計 →](../../docs/architecture/system.md) · [セキュリティ →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="隔離された Git worktree 上で Claude Code、Codex、Pi を並列実行するタブ" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### エージェントスウォームのオーケストレーション

大きなタスクを 1 つのコーディネーターに任せると、MCP オーケストレーションツール経由で複数のハーネスへ作業を分割し、隔離された worktree ごとに進行を追跡して結果を統合します。

[委任設計 →](../../docs/architecture/delegation/README.md) · [契約 →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="4 つのワーカーエージェントへ作業を分散するコーディネーター" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### パーソナルボット

リポジトリの外で定期スケジュールやオンデマンド実行を行う常駐ボット。バックグラウンドで作業し、確認が必要なときだけ専用チャットで報告します。

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="受信トレイ整理やリリース確認を自律実行するパーソナルボット一覧" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

チャットの隣に広がる無限のプログラマブルキャンバス。エージェントが 24 種の MCP ツールで編集可能な画面を描画し、スクリーンショットで確認。`.fig` や `.pen` のインポート、クリーンな JSX / Tailwind への書き出しにも対応します。

[デザインシステム →](../../docs/architecture/design-system.md) · [外部 MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="左側のチャットと右側の Exec Canvas 上の編集可能な画面レイアウト" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 内蔵動画エディタ

マルチトラックタイムライン上にドッキングされた AI エディタチャットでプロダクト動画やモーショングラフィックスを編集。指示を出すだけでクリップやタイトル、BGM を配置し、実フレームを確認して書き出せます。

[外部 MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="AI エディタチャットで構築したタイムラインを再生中の Exec 動画エディタ" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### エージェント操作対応ブラウザ

内蔵ブラウザで動作中のアプリを開いてレイアウト崩れを検証したり、モバイル幅へ切り替えたり、指定した DOM 要素のセレクタやスタイルを直接チャットへ渡せます。

[MCP 契約 →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="モバイル幅で表示検証と要素インスペクトを行う内蔵ブラウザ" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### ネイティブ PTY ターミナル

CLI エージェントやローカル開発サーバをフル機能の PTY ターミナルで実行。マネージドチャットと同じ Git worktree とファイルをそのまま共有します。

[IPC 契約 →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="同じ worktree を共有するネイティブ PTY ターミナル上の Codex CLI" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Markdown プランボード

リポジトリ内の Markdown プランファイルと直結したビジュアルボードで、Planned、Building、In review、Done の進捗を一覧できます。

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Markdown チェックリストと連動したプランボード" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### ローカルメモリ

エージェントはプロジェクトや個人の知見をプレーンな Markdown ノート（`~/exec/memory/personal/`）としてローカル保存し、保存前には差分プレビューで確認できます。

[メモリ設計 →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="ローカル検索可能なメモリ一覧とプレビュー確認" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 自律ゴールループ（Loops）

定期チェックや継続目標を設定すると、エージェントが独自の worktree 上で調査・再試行・テストを自律的に繰り返し、目標達成時に結果を報告します。

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md) · [契約 →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Achieved や Needs you の状態を管理する Loops コンソール" width="100%" /></picture></a>
</td>
</tr>
</table>

**その他の搭載機能:**

- **[外部 MCP 接続](../../docs/contracts/external-mcp.md):** Cursor、Antigravity、Claude Code から stdio MCP 経由で Exec Canvas や動画エディタツールを利用できます（アプリ終了時は自動起動し、ワークスペース単位で承認管理）。
- **[ライブアーティファクト](../../docs/architecture/intelligent-ui.md):** サンドボックス化されたインタラクティブ HTML レポート、図解、ダッシュボードを不変のバージョン履歴付きでチャット横に表示します。
- **[統合 MCP ツールハブ](../../docs/contracts/mcp.md):** `browser_*`、`computer_*`、`canvas_*`、`artifact_*`、`memory_*`、`loop_*` を全エージェントへ共通提供します。
- **[SSH リモートホスト](../../docs/operations/ssh-hosts-ubuntu.md):** Ubuntu 24.04 SSH マシンを登録し、コードが存在するリモート環境上で直接エージェントを実行できます。
- **[ソース管理とマルチエージェントレビュー](../../docs/contracts/source-control.md):** 差分のインライン確認、複数ハーネスによるコードレビュー、コミット・PR 作成を同じウィンドウ内で完結できます。
- **[プライバシーと Keychain セキュリティ](../../docs/architecture/security.md):** `EXEC_OSS_MODE=true` で完全ローカル動作。シークレットは macOS Keychain に保管され、ログは自動マスク、`DO_NOT_TRACK=1` で計測を無効化できます。問題報告（**Settings &gt; Privacy &amp; Data &gt; Report a problem**）はローカルにマスク済み診断 zip を出力します。

---

## 対応エージェント

主要チャットアダプター、厳選 CLI ツール、あらゆる ACP 互換エージェントをそのまま利用できます。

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
  <kbd>+ あらゆる ACP / CLI エージェント</kbd>
</p>

---

## インストール

### macOS — Apple Silicon & Intel

Apple Silicon (`arm64`) / Intel (`x86_64`) を自動判別して `/Applications/Exec.app` へインストール・起動する最も簡単な方法：

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

_またはビルドを直接ダウンロード：_

- **[execlabs.tech からダウンロード](https://execlabs.tech/desktop)**
- DMG 直接リンク：[macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [すべてのリリース](https://github.com/exec-labs-hq/exec/releases/latest)

> **DMG 手動インストールの注意：** 現在のビルドには Apple 公証が付与されていません。上記ターミナルコマンドをご利用いただくか、`Exec.app` をアプリケーションフォルダへコピー後、`xattr -dr com.apple.quarantine /Applications/Exec.app` を一度実行（または **システム設定 → プライバシーとセキュリティ → このまま開く** を選択）してください。2 回目以降のアップデートはアプリ内で自動適用されます。

---

## 仕組み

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

- **UI** は非信頼レイヤーとして画面描画のみを行い、型付き IPC 経由でホストを呼び出します。
- **Rust ホスト**（`apps/desktop/src-tauri`）が状態、Keychain シークレット、権限、全子プロセスを管理します。
- **Harness host**（`packages/core`）が各エージェントのプロトコルを単一イベントストリームへ統合します。
- エージェントは **MCP hub** 経由で Exec の各種ツールを呼び出します。
- **Cloud API**（`services/api`）はオプションです。`EXEC_OSS_MODE=true` ですべてローカル動作します。

### リポジトリ構成

| パス | 内容 |
| :--- | :--- |
| `apps/desktop/ui` | コンソール React フロントエンド（`features/` 配下に機能単位で分割） |
| `apps/desktop/src-tauri` | Rust デスクトップホストと内部クレート群 |
| `apps/desktop/native` | メディア・通知用 Swift ヘルパー |
| `packages/core` | Harness host、エージェントアダプター、MCP リレー、音声入力ランタイム |
| `packages/engine` | `exec-audiod`（CoreAudio / AEC / VAD 対応の低遅延 Rust 音声エンジン） |
| `packages/studio` | Exec Canvas エンジンとヘッドレスホスト |
| `packages/editor` | 動画エディタモデル、タイムラインコンパイラ、モーションキット |
| `services/api` | オプションのクラウド API（Go / Postgres） |
| `docs` | 設計ドキュメントと契約一覧 — [`docs/INDEX.md`](../../docs/INDEX.md) から参照 |

---

## 開発ガイド

動作要件：macOS、Node.js 20+、Rust stable、Go 1.26+、Docker、`brew install cmake meson ninja pkg-config`。

```bash
make install            # 依存関係のインストール
cp .env.example .env    # EXEC_OSS_MODE=true でアカウント不要のローカル実行
make engine             # ネイティブ音声エンジン (exec-audiod) のビルド
make dev                # Postgres、API、Vite、デスクトップアプリを起動
```

PR 作成前には検証スイートを実行してください：

```bash
bash scripts/agents/agent-verify
```

詳細は [CONTRIBUTING.md](../../CONTRIBUTING.md) と [`AGENTS.md`](../../AGENTS.md) をご覧ください。

---

## コミュニティ &amp; サポート

- **バグ報告・機能リクエスト：** [GitHub Issues](https://github.com/exec-labs-hq/exec/issues)（またはアプリ内 **Settings → Privacy &amp; Data → Report a problem**）。
- **セキュリティ報告：** [SECURITY.md](../../SECURITY.md) をご参照ください。
- **応援する：** リポジトリに **[Star](https://github.com/exec-labs-hq/exec)** を付けて日々のアップデートをチェックできます。

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Exec contributors" />
</a>

## ライセンス

Exec は [MIT License](../../LICENSE) のもとで公開されているオープンソースソフトウェアです。
