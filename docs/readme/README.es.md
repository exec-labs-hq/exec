<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="Estrellas en GitHub" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Descargas totales" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Última versión" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="Licencia: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs bienvenidos" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Plataforma: macOS Apple Silicon e Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <b>Español</b> · <a href="README.fr.md">Français</a> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">El espacio de trabajo guiado por voz para agentes de programación.</h2>

<p align="center">
  Código abierto y nativo para macOS. Trae tus propios agentes — Claude Code, Codex, Pi, OpenCode o Antigravity CLI — habla desde cualquier aplicación, ejecuta enjambres paralelos en Git worktrees aislados y construye junto a un terminal real, navegador, lienzo de diseño y editor de vídeo.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Descargar Exec</ins></a> &nbsp;·&nbsp; <a href="#instalación"><ins>Instalar desde terminal →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="Exec Desktop en macOS con cápsula de llamada de voz, hilos en Git worktrees aislados y Claude Code verificando cambios en el navegador" width="960" />
</p>

## Funciones principales

<table>
<tr>
<td width="50%" valign="middle">

### Voz desde cualquier aplicación

Mantén pulsada la tecla **Option** izquierda en cualquier lugar de tu Mac para hablarle a tu agente, o añade **Command** izquierda para modo manos libres. El audio pasa por el motor nativo en Rust (`exec-audiod`) con cancelación de eco y VAD, y las respuestas se reproducen en voz alta.

[Arquitectura →](../../docs/ARCHITECTURE.md) · [Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="Activación de voz con Option izquierdo en Exec mientras el agente corrige y verifica en el navegador" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Dictado en todo el sistema

Mantén pulsado **Control** izquierdo en cualquier editor, navegador o terminal y habla. Exec escribe texto técnico limpio justo en tu cursor y guarda el historial localmente.

[Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="Dictado técnico directo al cursor pulsando Control izquierdo" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Cada agente, lado a lado

Ejecuta Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot y más dentro de la misma consola. Cada tarea recibe su propio Git worktree aislado para que nunca choquen las ediciones.

[Sistema →](../../docs/architecture/system.md) · [Seguridad →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="Pestañas de Claude Code, Codex y Pi corriendo en paralelo en Git worktrees aislados" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orquestación de enjambres

Entrega una tarea compleja a un agente coordinador. Divide el trabajo entre múltiples agentes en worktrees aislados mediante herramientas MCP, monitoriza cada hilo en vivo y consolida el resultado.

[Delegación →](../../docs/architecture/delegation/README.md) · [Contrato →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="Agente coordinador dividiendo un rediseño entre cuatro trabajadores en worktrees aislados" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bots personales

Ejecuta agentes persistentes fuera de cualquier repositorio según horarios programados o bajo demanda. Trabajan en segundo plano y te avisan en su propio chat cuando requieren revisión.

[Loops y Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="Lista de bots personales ejecutando clasificación de correo y revisiones en segundo plano" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Diseña pantallas junto a tu conversación sobre un lienzo programable infinito. Los agentes crean marcos editables con 24 herramientas MCP de lienzo, validan capturas, importan `.fig` / `.pen` y exportan JSX y Tailwind limpios.

[Sistema de diseño →](../../docs/architecture/design-system.md) · [MCP externo →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="Vista dividida con chat y pantallas editables en Exec Canvas" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Editor de vídeo integrado

Edita vídeos de producto y gráficos en movimiento con un chat de IA acoplado sobre una línea de tiempo multipista. Pide un montaje, deja que el agente coloque clips y música, previsualiza fotogramas reales y exporta.

[MCP externo →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Línea de tiempo multipista reproduciendo un teaser montado por el chat del editor" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Navegador controlado por agentes

Los agentes abren tu app local en el navegador integrado para comprobar correcciones, probar tamaños móviles y capturar cualquier elemento del DOM directo al chat.

[Contrato MCP →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="Navegador integrado comprobando vista móvil e inspección de elementos" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Terminales PTY nativos

Ejecuta CLIs interactivos y servidores locales dentro de terminales PTY completos que comparten el mismo Git worktree y archivos que tus chats gestionados.

[Contrato IPC →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="Codex CLI corriendo en un terminal PTY nativo compartiendo worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Planes en Markdown

Sigue cada tarea en un tablero visual respaldado por archivos Markdown reales en tu repositorio, avanzando entre En construcción, En revisión y Hecho.

[Loops y Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Tablero de planes sincronizado con listas Markdown" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Memoria local

Los agentes guardan aprendizajes en notas Markdown locales (`~/exec/memory/personal/`) con búsqueda rápida y vista previa de cambios antes de almacenarlos.

[Memoria →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="Vista de memoria local con notas buscables y previsualización" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bucles autónomos (Loops)

Programa revisiones periódicas o metas autónomas para que un agente investigue, reintente y ejecute pruebas en su propio worktree hasta alcanzar el objetivo.

[Loops y Plans →](../../docs/architecture/loops-and-plans.md) · [Contrato →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Consola Loops mostrando estados Achieved y Needs you" width="100%" /></picture></a>
</td>
</tr>
</table>

**También incluido:**

- **[Servidor MCP externo](../../docs/contracts/external-mcp.md):** Conecta Cursor, Antigravity o Claude Code a las herramientas de Exec Canvas y Vídeo vía stdio MCP (con arranque automático y permisos por espacio de trabajo).
- **[Artefactos en vivo](../../docs/architecture/intelligent-ui.md):** Informes HTML interactivos, diagramas y paneles en sandbox junto al chat con historial inmutable de versiones.
- **[Hub MCP unificado](../../docs/contracts/mcp.md):** Herramientas compartidas (`browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`) para todos los agentes.
- **[Hosts remotos por SSH](../../docs/operations/ssh-hosts-ubuntu.md):** Conecta máquinas Ubuntu 24.04 por SSH y ejecuta agentes directamente donde vive tu código.
- **[Control de código y revisiones multi-agente](../../docs/contracts/source-control.md):** Revisa diffs en línea, pide auditorías a múltiples modelos y redacta commits o PRs sin salir de la ventana.
- **[Privacidad y seguridad en Keychain](../../docs/architecture/security.md):** Modo local completo con `EXEC_OSS_MODE=true`; claves en el Llavero de macOS, logs redactados automáticamente, `DO_NOT_TRACK=1` para desactivar métricas y diagnósticos locales en zip redactado mediante **Settings &gt; Privacy &amp; Data &gt; Report a problem**.

---

## Agentes compatibles

Usa tus propios agentes: adaptadores gestionados, CLIs curados en terminal y cualquier agente compatible con ACP.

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
  <kbd>+ cualquier agente ACP / CLI</kbd>
</p>

---

## Instalación

### macOS — Apple Silicon e Intel

La forma más rápida de instalar Exec Desktop (detecta automáticamente `arm64` o `x86_64`, verifica la descarga, instala en `/Applications/Exec.app` y abre la aplicación):

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

_O descarga la compilación manualmente:_

- **[Descargar desde execlabs.tech](https://execlabs.tech/desktop)**
- Descargas DMG directas: [macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [Todas las versiones](https://github.com/exec-labs-hq/exec/releases/latest)

> **Nota para descargas manuales de DMG:** Exec aún no cuenta con notarización de Apple. Usa el comando de terminal anterior o, tras arrastrar `Exec.app` a Aplicaciones, ejecuta `xattr -dr com.apple.quarantine /Applications/Exec.app` (o ábrelo desde **Ajustes del Sistema → Privacidad y seguridad → Abrir igualmente**).

---

## Cómo funciona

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

- La **UI** no es confiable; solo dibuja la interfaz y realiza llamadas IPC tipadas.
- El **host en Rust** (`apps/desktop/src-tauri`) controla estado, Keychain de macOS, permisos y procesos hijos.
- El **harness host** (`packages/core`) normaliza los protocolos de cada agente en un único flujo de eventos.
- Los agentes llaman de vuelta a Exec mediante el **hub MCP**.
- La **API en la nube** (`services/api`) es opcional; con `EXEC_OSS_MODE=true` todo funciona localmente.

### Mapa del repositorio

| Ruta | Descripción |
| :--- | :--- |
| `apps/desktop/ui` | Interfaz React de la consola (por funcionalidad en `features/`) |
| `apps/desktop/src-tauri` | Host Rust de escritorio y crates internos |
| `apps/desktop/native` | Utilidades Swift nativas para multimedia y notificaciones |
| `packages/core` | Harness host, adaptadores por agente, relé MCP y entrada de voz |
| `packages/engine` | `exec-audiod`, motor de audio en Rust de baja latencia |
| `packages/studio` | Motor de Exec Canvas y host headless |
| `packages/editor` | Modelo del editor de vídeo, compilador de línea de tiempo y kit de movimiento |
| `services/api` | API en la nube opcional (Go, Postgres) |
| `docs` | Especificaciones y contratos — comienza en [`docs/INDEX.md`](../../docs/INDEX.md) |

---

## Desarrollo

Requiere macOS, Node.js 20+, Rust estable, Go 1.26+, Docker y `brew install cmake meson ninja pkg-config`.

```bash
make install            # instalar dependencias
cp .env.example .env    # usa EXEC_OSS_MODE=true para trabajar sin cuenta
make engine             # compilar el motor de audio nativo
make dev                # iniciar Postgres, API, Vite y la app de escritorio
```

Ejecuta `bash scripts/agents/agent-verify` antes de abrir un pull request y consulta [CONTRIBUTING.md](../../CONTRIBUTING.md) y [`AGENTS.md`](../../AGENTS.md).

---

## Comunidad y soporte

- **Errores e ideas:** Abre un issue en **[GitHub Issues](https://github.com/exec-labs-hq/exec/issues)** (o usa **Settings → Privacy &amp; Data → Report a problem**).
- **Seguridad:** Consulta [SECURITY.md](../../SECURITY.md).
- **Apoya el proyecto:** Dale **[Star](https://github.com/exec-labs-hq/exec)** al repositorio.

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Colaboradores de Exec" />
</a>

## Licencia

Exec es software libre y de código abierto bajo la [Licencia MIT](../../LICENSE).
