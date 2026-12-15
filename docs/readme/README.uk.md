<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="Зірки на GitHub" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Загальні завантаження" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Останній реліз" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="Ліцензія: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PR вітаються" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Платформа: macOS Apple Silicon та Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <b>Українська</b></sub>
</p>

<h2 align="center">Голосове робоче середовище для ШІ-агентів програмування.</h2>

<p align="center">
  Відкритий нативний застосунок для macOS. Підключайте власні Claude Code, Codex, Pi, OpenCode або Antigravity CLI, керуйте голосом із будь-якої програми, запускайте рої агентів в ізольованих Git worktree та працюйте зі справжнім терміналом, браузером, полотном дизайну й відеоредактором.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Завантажити Exec</ins></a> &nbsp;·&nbsp; <a href="#встановлення"><ins>Встановити через термінал →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="Exec Desktop на macOS із голосовим віджетом, ізольованими Git worktree та Claude Code" width="960" />
</p>

## Можливості

<table>
<tr>
<td width="50%" valign="middle">

### Голос із будь-якої програми

Затисніть лівий **Option** у будь-якій програмі на Mac, щоб звернутися до агента, або додайте лівий **Command** для режиму hands-free. Нативний Rust-аудіорушій (`exec-audiod`) пригнічує відлуння та розпізнає мовлення, а відповідь озвучується.

[Архітектура →](../../docs/ARCHITECTURE.md) · [Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="Голосове керування Exec лівою клавішею Option" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Системна диктовка

Затисніть лівий **Control** у будь-якому редакторі, браузері чи терміналі — Exec запише чистий технічний текст прямо в курсор і збереже історію локально.

[Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="Технічна диктовка у позицію курсора" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Усі агенти поруч

Запускайте Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot та інші в одній консолі. Кожне завдання отримує власний ізольований Git worktree.

[Система →](../../docs/architecture/system.md) · [Безпека →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="Вкладки Claude Code, Codex і Pi в ізольованих Git worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Оркестрація роїв агентів

Доручіть складне завдання агенту-координатору: він розділить роботу між кількома виконавцями в ізольованих worktree через MCP-інструменти та зведе результати.

[Делегування →](../../docs/architecture/delegation/README.md) · [Контракт →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="Координатор розподіляє роботу між чотирма агентами" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Персональні боти

Фонові агенти поза репозиторіями, які працюють за розкладом або за запитом та звітують в окремому чаті.

[Loops і Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="Список персональних фонових ботів" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Проєктуйте інтерфейси поруч із чатом на нескінченному програмованому полотні через 24 MCP-інструменти з імпортом `.fig` / `.pen` та експортом у JSX і Tailwind.

[Дизайн-система →](../../docs/architecture/design-system.md) · [Зовнішній MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="Редаговані мобільні екрани на Exec Canvas поруч із чатом" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Вбудований відеоредактор

Монтуйте продуктові відео та моушн-графіку за допомогою ШІ-чату поверх багатодоріжкової шкали часу з попереднім переглядом реальних кадрів та експортом.

[Зовнішній MCP →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Багатодоріжковий відеоредактор Exec" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Браузер під керуванням агентів

Агенти відкривають локальний застосунок у вбудованому браузері, перевіряють мобільні розміри та передають DOM-елементи прямо в чат.

[MCP-контракт →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="Вбудований браузер для перевірки мобільної верстки" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Нативні PTY-термінали

Повноцінні PTY-термінали, які поділяють той самий Git worktree і файли з керованими чатами агентів.

[IPC-контракт →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="Codex CLI у нативному PTY-терміналі Exec" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Markdown-плани

Візуальна дошка завдань, напряму пов'язана з Markdown-файлами планів у репозиторії.

[Loops і Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Дошка планів на базі Markdown" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Локальна пам'ять

Агенти зберігають нотатки у звичайних Markdown-файлах (`~/exec/memory/personal/`) із швидким пошуком і попереднім переглядом змін.

[Пам'ять →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="Локальна пам'ять і перегляд змін" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Автономні цикли (Loops)

Плануйте періодичні перевірки або тривалі цілі — агент досліджує, тестує у власному worktree та звітує після досягнення мети.

[Loops і Plans →](../../docs/architecture/loops-and-plans.md) · [Контракт →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Консоль Loops зі статусами виконання" width="100%" /></picture></a>
</td>
</tr>
</table>

**Також у комплекті:**

- **[Зовнішній MCP-сервер](../../docs/contracts/external-mcp.md):** Підключайте Cursor, Antigravity або Claude Code до інструментів Canvas і відео через stdio MCP.
- **[Живі артефакти](../../docs/architecture/intelligent-ui.md):** Інтерактивні HTML-звіти й діаграми в пісочниці з незмінною історією версій.
- **[Єдиний MCP-хаб](../../docs/contracts/mcp.md):** Спільні інструменти `browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`.
- **[Віддалені SSH-хости](../../docs/operations/ssh-hosts-ubuntu.md):** Запускайте агентів на серверах Ubuntu 24.04 через SSH.
- **[Керування кодом та огляди](../../docs/contracts/source-control.md):** Перегляд diff, мультиагентне рев'ю, коміти та PR.
- **[Приватність і Keychain](../../docs/architecture/security.md):** Повністю локальний режим `EXEC_OSS_MODE=true`, ключі в macOS Keychain, авторедакція логів, `DO_NOT_TRACK=1`.

---

## Підтримувані агенти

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
  <kbd>+ будь-який ACP / CLI агент</kbd>
</p>

---

## Встановлення

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

- **[Завантажити з execlabs.tech](https://execlabs.tech/desktop)** · [Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg)

> **Примітка для ручного DMG-встановлення:** Збірки ще не нотаризовані Apple. Скористайтесь командою вище або виконайте `xattr -dr com.apple.quarantine /Applications/Exec.app` після копіювання до Програм.

---

## Розробка

Архітектурні специфікації та правила участі: [`docs/INDEX.md`](../../docs/INDEX.md), [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md), [CONTRIBUTING.md](../../CONTRIBUTING.md), [`AGENTS.md`](../../AGENTS.md).

```bash
make install && cp .env.example .env && make engine && make dev
bash scripts/agents/agent-verify
```

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Учасники Exec" />
</a>

## Ліцензія

[Ліцензія MIT](../../LICENSE).
