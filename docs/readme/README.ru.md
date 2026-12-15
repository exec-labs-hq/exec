<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="Звёзды на GitHub" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Всего загрузок" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Последний релиз" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="Лицензия: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PR приветствуются" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Платформа: macOS Apple Silicon и Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <b>Русский</b> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">Голосовое рабочее пространство для ИИ-агентов разработки.</h2>

<p align="center">
  Открытое нативное приложение для macOS. Подключайте свои Claude Code, Codex, Pi, OpenCode или Antigravity CLI, отдавайте команды голосом из любого приложения, запускайте рои агентов в изолированных Git worktree и работайте вместе с терминалом, браузером, холстом дизайна и видеоредактором.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Скачать Exec</ins></a> &nbsp;·&nbsp; <a href="#установка"><ins>Установить через терминал →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="Exec Desktop на macOS с виджетом голосового вызова, изолированными Git worktree и Claude Code" width="960" />
</p>

## Возможности

<table>
<tr>
<td width="50%" valign="middle">

### Голос из любого приложения

Зажмите левый **Option** в любом приложении Mac, чтобы поговорить с агентом, или добавьте левый **Command** для режима hands-free. Нативный аудиодвижок на Rust (`exec-audiod`) подавляет эхо и определяет речь, а ответ озвучивается вслух.

[Архитектура →](../../docs/ARCHITECTURE.md) · [Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="Голосовое управление Exec по левому Option" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Системная диктовка

Зажмите левый **Control** в любом редакторе, браузере или терминале. Exec аккуратно преобразует речь в технический текст прямо в позицию курсора и хранит историю локально.

[Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="Техническая диктовка в курсор по левому Control" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Все агенты рядом

Запускайте Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot и другие агенты в одной консоли. У каждой задачи свой изолированный Git worktree, поэтому правки не конфликтуют.

[Система →](../../docs/architecture/system.md) · [Безопасность →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="Вкладки Claude Code, Codex и Pi в изолированных Git worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Оркестрация роя агентов

Передайте крупную задачу агенту-координатору. Он распределит подзадачи по разным агентам в изолированных worktree через MCP и соберёт итоги воедино.

[Делегирование →](../../docs/architecture/delegation/README.md) · [Контракт →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="Координатор распределяет работу между четырьмя агентами" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Персональные боты

Постоянные фоновые агенты вне репозиториев, работающие по расписанию или запросу и сообщающие результат в отдельном чате.

[Loops и Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="Персональные фоновые боты в Exec" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Проектируйте экраны рядом с чатом на бесконечном программируемом холсте с помощью 24 MCP-инструментов, импортом `.fig` / `.pen` и экспортом в JSX и Tailwind.

[Дизайн-система →](../../docs/architecture/design-system.md) · [Внешний MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="Редактируемые мобильные экраны на Exec Canvas рядом с чатом" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Встроенный видеоредактор

Монтируйте продуктовые ролики и моушн-графику через ИИ-чат поверх многодорожечного таймлайна с предпросмотром реальных кадров и экспортом.

[Внешний MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Многодорожечный видеоредактор Exec" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Браузер для агентов

Встроенный браузер позволяет агентам проверять локальные страницы, переключаться в мобильный вид и захватывать DOM-элементы прямо в чат.

[MCP-контракт →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="Встроенный браузер с проверкой мобильной вёрстки" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Нативные PTY-терминалы

Полноценные PTY-терминалы для CLI-агентов и локальных серверов, делящие один Git worktree с вашими чатами.

[IPC-контракт →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="Codex CLI в нативном PTY-терминале Exec" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Планы в Markdown

Визуальная доска задач, напрямую связанная с Markdown-планами в репозитории.

[Loops и Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Доска планов на базе Markdown-чеклистов" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Локальная память

Агенты сохраняют заметки в обычных Markdown-файлах (`~/exec/memory/personal/`) с быстрым поиском и просмотром изменений перед сохранением.

[Память →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="Локальная база знаний и предпросмотр памяти" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Автономные циклы (Loops)

Планируйте регулярные проверки или автономные цели: агент исследует, тестирует и отчитывается по достижении результата.

[Loops и Plans →](../../docs/architecture/loops-and-plans.md) · [Контракт →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Консоль Loops со статусами задач" width="100%" /></picture></a>
</td>
</tr>
</table>

**Также в комплекте:**

- **[Внешний MCP-сервер](../../docs/contracts/external-mcp.md):** Подключайте Cursor, Antigravity или Claude Code к инструментам Canvas и видео по stdio MCP.
- **[Живые артефакты](../../docs/architecture/intelligent-ui.md):** Интерактивные HTML-отчёты и диаграммы в песочнице с историей версий.
- **[Единый MCP-хаб](../../docs/contracts/mcp.md):** Общий набор `browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`.
- **[Удалённые хосты по SSH](../../docs/operations/ssh-hosts-ubuntu.md):** Запуск агентов на серверах Ubuntu 24.04 напрямую из окна Exec.
- **[Контроль версий и ревью](../../docs/contracts/source-control.md):** Просмотр diff, мульти-агентное ревью, коммиты и PR.
- **[Приватность и Keychain](../../docs/architecture/security.md):** Автономный режим `EXEC_OSS_MODE=true`, ключи в macOS Keychain, авторедакция логов, `DO_NOT_TRACK=1`.

---

## Поддерживаемые агенты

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
  <kbd>+ любой ACP / CLI агент</kbd>
</p>

---

## Установка

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

- **[Скачать с execlabs.tech](https://execlabs.tech/desktop)** · [Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg)

> **Примечание для ручной установки DMG:** Сборки пока не нотаризованы Apple. Используйте команду терминала выше или выполните `xattr -dr com.apple.quarantine /Applications/Exec.app` после переноса в Программы.

---

## Разработка

Документация архитектуры и участия в проекте: [`docs/INDEX.md`](../../docs/INDEX.md), [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md), [CONTRIBUTING.md](../../CONTRIBUTING.md), [`AGENTS.md`](../../AGENTS.md).

```bash
make install && cp .env.example .env && make engine && make dev
bash scripts/agents/agent-verify
```

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Участники Exec" />
</a>

## Лицензия

[Лицензия MIT](../../LICENSE).
