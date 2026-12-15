<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="GitHub stars" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="총 다운로드 수" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="최신 릴리스" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="라이선스: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PR 환영" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="지원 플랫폼: macOS Apple Silicon 및 Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <b>한국어</b> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">코딩 에이전트를 위한 음성 중심 데스크톱 워크스페이스.</h2>

<p align="center">
  오픈 소스 네이티브 macOS 앱. 기존에 쓰던 Claude Code, Codex, Pi, OpenCode, Antigravity CLI를 그대로 연결하고, Mac 어디서나 음성으로 지시하세요. 격리된 Git worktree에서 에이전트 스웜을 병렬로 실행하고, 터미널·브라우저·디자인 캔버스·비디오 에디터와 함께 개발할 수 있습니다.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Exec 다운로드</ins></a> &nbsp;·&nbsp; <a href="#설치"><ins>터미널로 설치 →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="macOS용 Exec Desktop: 실시간 음성 호출 알약 UI, 격리된 Git worktree 스레드 및 브라우저 검증을 완료한 Claude Code" width="960" />
</p>

## 주요 기능

<table>
<tr>
<td width="50%" valign="middle">

### 어디서나 음성으로 명령

Mac의 어느 앱에서나 왼쪽 **Option** 키를 누른 채 에이전트에게 말하세요. 왼쪽 **Command** 키를 함께 누르면 핸즈프리 모드가 됩니다. 네이티브 Rust 오디오 엔진(`exec-audiod`)이 에코 제거와 VAD로 음성을 캡처하며 답변도 음성으로 재생됩니다.

[아키텍처 →](../../docs/ARCHITECTURE.md) · [데스크톱 →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="왼쪽 Option 키로 Exec 음성을 호출해 에이전트가 수정하고 브라우저로 확인하는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 시스템 전역 받아쓰기

에디터, 브라우저, 터미널 어디서든 왼쪽 **Control** 키를 누르고 말하면 정확한 기술 텍스트가 커서 위치에 바로 입력됩니다. 음성 기록은 로컬에만 저장됩니다.

[데스크톱 →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="왼쪽 Control 키로 프롬프트 입력창에 기술 명령을 받아쓰는 모습" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 모든 에이전트를 나란히 실행

Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot 등을 하나의 콘솔에서 동시에 실행하세요. 각 작업마다 독립된 Git worktree가 생성되어 파일 충돌이 발생하지 않습니다.

[시스템 설계 →](../../docs/architecture/system.md) · [보안 →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="독립 Git worktree에서 병렬 실행 중인 Claude Code, Codex, Pi 탭" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 에이전트 스웜 오케스트레이션

큰 작업을 코디네이터 에이전트에 맡기면 MCP 오케스트레이션 도구를 통해 여러 하니스에 작업을 분할하고, 격리된 worktree별 진행 상황을 실시간으로 추적한 뒤 결과를 취합합니다.

[위임 아키텍처 →](../../docs/architecture/delegation/README.md) · [계약 →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="체크아웃 개편 작업을 4개의 워커 하니스로 분배한 코디네이터" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 개인용 봇(Bots)

저장소 밖에서 예약 일정이나 요청에 따라 독립적으로 동작하는 백그라운드 에이전트입니다. 백그라운드에서 작업을 처리한 뒤 확인이 필요할 때 전용 채팅으로 보고합니다.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="받은편지함 분류, 스탠드업, 릴리스 점검을 수행하는 개인용 봇 목록" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

대화 옆의 무한 프로그래밍 캔버스에서 화면을 바로 디자인하세요. 에이전트가 24개의 MCP 캔버스 도구로 편집 가능한 프레임을 제작하고 스크린샷으로 검증하며, `.fig`·`.pen` 가져오기와 JSX/Tailwind 내보내기를 지원합니다.

[디자인 시스템 →](../../docs/architecture/design-system.md) · [외부 MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="왼쪽 채팅과 오른쪽 Exec Canvas의 편집 가능한 모바일 결제 화면" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 내장 비디오 에디터

멀티 트랙 타임라인 위에 도킹된 AI 에디터 채팅으로 제품 영상과 모션 그래픽을 편집하세요. 원하는 컷을 말하면 클립·타이틀·오디오를 배치하고 실제 프레임을 미리 본 뒤 내보낼 수 있습니다.

[외부 MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="에디터 채팅이 구성한 론칭 티저 타임라인을 재생 중인 Exec 비디오 에디터" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 에이전트 제어 브라우저

내장 브라우저에서 실행 중인 앱을 열어 수정 사항을 검증하고, 모바일 뷰포트 프리셋으로 전환하며, 원하는 DOM 요소를 선택해 바로 채팅으로 전달할 수 있습니다.

[MCP 계약 →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="모바일 뷰포트 검증과 요소 선택이 가능한 내장 브라우저" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 네이티브 PTY 터미널

CLI 하니스와 로컬 개발 서버를 관리형 에이전트 채팅과 동일한 Git worktree 및 파일을 공유하는 네이티브 PTY 터미널 탭에서 실행하세요.

[IPC 계약 →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="채팅과 worktree를 공유하는 네이티브 PTY 터미널에서 실행 중인 Codex CLI" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Markdown 플랜 보드

저장소의 Markdown 플랜 파일과 직접 연동되는 비주얼 보드에서 계획됨(Planned) → 진행 중(Building) → 리뷰 중(In review) → 완료(Done) 흐름을 관리합니다.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Markdown 체크리스트 기반의 Building, In review, Done 보드" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 로컬 메모리

에이전트가 프로젝트와 개인 노하우를 일반 Markdown 파일(`~/exec/memory/personal/`)로 로컬에 저장하며, 저장 전 diff 미리보기를 통해 직접 검토할 수 있습니다.

[메모리 구조 →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="로컬 검색 가능한 메모리 노트 및 프리뷰 검토 화면" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### 자율 목표 루프(Loops)

정기 점검이나 장기 목표 루프를 예약하면 에이전트가 독립 worktree에서 스스로 조사·재시도·테스트를 반복하고 목표 달성 시 보고합니다.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md) · [계약 →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Achieved 및 Needs you 상태를 추적하는 Loops 콘솔" width="100%" /></picture></a>
</td>
</tr>
</table>

**함께 제공되는 기능:**

- **[외부 MCP 서버](../../docs/contracts/external-mcp.md):** Cursor, Antigravity, Claude Code에서 stdio MCP로 Exec Canvas 및 비디오 도구에 직접 연결할 수 있습니다(앱이 닫혀 있으면 백그라운드에서 자동 실행, 워크스페이스별 승인 관리).
- **[라이브 아티팩트](../../docs/architecture/intelligent-ui.md):** 샌드박스화된 인터랙티브 HTML 리포트, 다이어그램, 대시보드를 불변 버전 기록과 함께 채팅 옆에 표시합니다.
- **[통합 MCP 도구 허브](../../docs/contracts/mcp.md):** 모든 하니스에 `browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*` 도구를 일관되게 제공합니다.
- **[SSH 원격 호스트](../../docs/operations/ssh-hosts-ubuntu.md):** Ubuntu 24.04 SSH 머신을 등록해 코드가 위치한 원격 서버에서 바로 에이전트를 실행하세요.
- **[소스 제어 및 멀티 에이전트 리뷰](../../docs/contracts/source-control.md):** 인라인 diff 확인, 다중 에이전트 코드 리뷰, 커밋 및 PR 초안 작성을 한 화면에서 처리합니다.
- **[프라이버시 및 Keychain 보안](../../docs/architecture/security.md):** `EXEC_OSS_MODE=true`로 완전 오프라인 실행. 시크릿은 macOS Keychain에 보관되고 로그는 자동 마스킹되며 `DO_NOT_TRACK=1`로 측정을 끌 수 있습니다. 문제 신고(**Settings &gt; Privacy &amp; Data &gt; Report a problem**) 시 로컬에 마스킹된 진단 zip을 생성합니다.

---

## 지원 에이전트

관리형 채팅 어댑터, 엄선된 터미널 CLI 및 모든 ACP 호환 에이전트를 함께 실행할 수 있습니다.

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
  <kbd>+ 모든 ACP / CLI 에이전트</kbd>
</p>

---

## 설치

### macOS — Apple Silicon & Intel

Apple Silicon (`arm64`) 및 Intel (`x86_64`)을 자동 감지해 `/Applications/Exec.app`에 설치하고 실행합니다:

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

_또는 직접 빌드 다운로드:_

- **[execlabs.tech에서 다운로드](https://execlabs.tech/desktop)**
- DMG 직접 받기: [macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [전체 릴리스](https://github.com/exec-labs-hq/exec/releases/latest)

> **수동 DMG 설치 참고:** 아직 Apple 공증이 적용되지 않았습니다. 위 터미널 명령어를 사용하거나, `Exec.app`을 응용 프로그램 폴더로 복사한 뒤 `xattr -dr com.apple.quarantine /Applications/Exec.app`을 한 번 실행하세요(**시스템 설정 → 개인정보 보호 및 보안 → 확인 없이 열기**도 가능). 이후 업데이트는 앱 내부에서 자동 진행됩니다.

---

## 동작 구조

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

- **UI**는 비신뢰 영역으로 화면 렌더링과 타입 검증된 IPC 호출만 수행합니다.
- **Rust 호스트**(`apps/desktop/src-tauri`)가 상태, macOS Keychain 시크릿, 권한, 모든 자식 프로세스를 총괄합니다.
- **Harness host**(`packages/core`)가 각 에이전트 프로토콜을 하나의 공통 이벤트 스트림으로 변환합니다.
- 에이전트는 **MCP hub**를 통해 Exec 도구를 호출합니다.
- **Cloud API**(`services/api`)는 선택 사항이며 `EXEC_OSS_MODE=true`로 100% 로컬 구동됩니다.

### 저장소 구조

| 경로 | 역할 |
| :--- | :--- |
| `apps/desktop/ui` | 콘솔 React 프론트엔드 (`features/` 아래 기능별 모듈) |
| `apps/desktop/src-tauri` | Rust 데스크톱 호스트 및 내부 크레이트 |
| `apps/desktop/native` | 미디어·알림용 Swift 헬퍼 |
| `packages/core` | Harness host, 에이전트 어댑터, MCP 릴레이, 음성 입력 런타임 |
| `packages/engine` | `exec-audiod` 저지연 Rust 오디오 엔진 (CoreAudio, AEC, VAD) |
| `packages/studio` | Exec Canvas 엔진 및 헤드리스 호스트 |
| `packages/editor` | 비디오 에디터 모델, 타임라인 컴파일러, 모션 키트 |
| `services/api` | 선택형 클라우드 API (Go, Postgres) |
| `docs` | 아키텍처 명세 및 계약 — [`docs/INDEX.md`](../../docs/INDEX.md) 참고 |

---

## 로컬 개발

macOS, Node.js 20+, Rust stable, Go 1.26+, Docker, `brew install cmake meson ninja pkg-config`가 필요합니다.

```bash
make install            # 워크스페이스 의존성 설치
cp .env.example .env    # EXEC_OSS_MODE=true 설정 시 계정 없이 실행 가능
make engine             # 네이티브 오디오 엔진 (exec-audiod) 빌드
make dev                # Postgres, API, Vite 및 데스크톱 앱 실행
```

PR을 열기 전에 전체 검증 게이트를 실행하세요:

```bash
bash scripts/agents/agent-verify
```

자세한 내용은 [CONTRIBUTING.md](../../CONTRIBUTING.md) 및 [`AGENTS.md`](../../AGENTS.md)를 확인하세요.

---

## 커뮤니티 &amp; 지원

- **버그 제보 및 기능 제안:** [GitHub Issues](https://github.com/exec-labs-hq/exec/issues) (또는 앱 내 **Settings → Privacy &amp; Data → Report a problem**).
- **보안 제보:** [SECURITY.md](../../SECURITY.md)를 참고해 주세요.
- **응원하기:** 저장소에 **[Star](https://github.com/exec-labs-hq/exec)** 를 눌러 업데이트 소식을 받아보세요.

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Exec contributors" />
</a>

## 라이선스

Exec은 [MIT License](../../LICENSE) 하에 무료로 제공되는 오픈 소스 프로젝트입니다.
