<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="Estrelas no GitHub" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Downloads totais" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Última versão" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="Licença: MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs bem-vindos" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Plataforma: macOS Apple Silicon e Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <a href="README.fr.md">Français</a> · <b>Português</b> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">O workspace guiado por voz para agentes de programação.</h2>

<p align="center">
  Código aberto e nativo para macOS. Traga seus próprios agentes — Claude Code, Codex, Pi, OpenCode ou Antigravity CLI — fale de qualquer app, execute enxames em paralelo em Git worktrees isolados e trabalhe com terminal real, navegador, canvas de design e editor de vídeo.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Baixar Exec</ins></a> &nbsp;·&nbsp; <a href="#instalação"><ins>Instalar via Terminal →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="Exec Desktop no macOS mostrando a cápsula de chamada de voz, Git worktrees isolados e Claude Code validando a correção no navegador" width="960" />
</p>

## Recursos

<table>
<tr>
<td width="50%" valign="middle">

### Voz de qualquer aplicativo

Segure **Option** esquerdo em qualquer lugar do Mac para falar com seu agente, ou adicione **Command** esquerdo para o modo mãos livres. O motor de áudio nativo em Rust (`exec-audiod`) captura com cancelamento de eco e VAD, e a resposta é reproduzida em voz alta.

[Arquitetura →](../../docs/ARCHITECTURE.md) · [Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="Segurar Option esquerdo ativa a chamada de voz do Exec enquanto o agente corrige e valida no navegador" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Ditado em todo o sistema

Segure **Control** esquerdo em qualquer editor, navegador ou terminal e fale. O Exec transcreve texto técnico limpo diretamente no seu cursor e mantém o histórico local.

[Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="Ditado técnico direto no cursor ao segurar Control esquerdo" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Todos os agentes lado a lado

Execute Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot e outros no mesmo console. Cada tarefa recebe seu próprio Git worktree isolado para evitar colisões.

[Sistema →](../../docs/architecture/system.md) · [Segurança →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="Abas do Claude Code, Codex e Pi rodando em paralelo em Git worktrees isolados" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orquestração de enxames

Entregue uma tarefa complexa a um agente coordenador. Ele divide o trabalho entre vários agentes em worktrees isolados via ferramentas MCP, acompanha tudo ao vivo e consolida os resultados.

[Delegação →](../../docs/architecture/delegation/README.md) · [Contrato →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="Coordenador distribuindo trabalho entre quatro agentes trabalhadores em worktrees isolados" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bots pessoais

Execute agentes persistentes fora de qualquer repositório por agendamento ou sob demanda. Eles trabalham em segundo plano e avisam em seu próprio chat quando precisam de você.

[Loops e Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="Bots pessoais executando triagem e checagens em segundo plano" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Crie telas ao lado da conversa em um canvas infinito e programável. Os agentes montam frames editáveis com 24 ferramentas MCP, conferem capturas, importam `.fig` / `.pen` e exportam JSX e Tailwind limpos.

[Design System →](../../docs/architecture/design-system.md) · [MCP externo →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="Tela dividida com chat à esquerda e interfaces editáveis no Exec Canvas à direita" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Editor de vídeo integrado

Edite vídeos de produto e motion graphics com um chat de IA acoplado sobre uma timeline multipista. Peça um corte, visualize frames reais e exporte.

[MCP externo →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Editor de vídeo do Exec reproduzindo um teaser montado pelo chat do editor" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Navegador controlado por agentes

Os agentes abrem seu app no navegador integrado para validar correções, testar em largura móvel e capturar elementos do DOM direto para o chat.

[Contrato MCP →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="Navegador integrado validando layout móvel e inspeção de elementos" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Terminais PTY nativos

Rode CLIs interativos e servidores locais em terminais PTY completos compartilhando o mesmo Git worktree e arquivos dos seus chats.

[Contrato IPC →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="Codex CLI rodando em terminal PTY nativo no mesmo worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Planos em Markdown

Acompanhe cada entrega em um quadro visual conectado diretamente aos arquivos Markdown de plano do seu repositório.

[Loops e Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Quadro de planos conectado a checklists Markdown" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Memória local

Os agentes salvam lições do projeto em notas Markdown locais (`~/exec/memory/personal/`) com busca rápida e pré-visualização antes de salvar.

[Memória →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="Visualização de Memória local com busca rápida e pré-visualização" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Loops autônomos de metas

Agende verificações recorrentes ou objetivos contínuos: o agente investiga, tenta novamente e testa em seu próprio worktree até concluir a meta.

[Loops e Plans →](../../docs/architecture/loops-and-plans.md) · [Contrato →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Console Loops acompanhando execuções autônomas Achieved e Needs you" width="100%" /></picture></a>
</td>
</tr>
</table>

**Também incluído:**

- **[Servidor MCP externo](../../docs/contracts/external-mcp.md):** Conecte Cursor, Antigravity ou Claude Code às ferramentas do Exec Canvas e Vídeo via stdio MCP.
- **[Artefatos ao vivo](../../docs/architecture/intelligent-ui.md):** Relatórios HTML interativos, diagramas e painéis em sandbox com histórico imutável de versões.
- **[Hub MCP unificado](../../docs/contracts/mcp.md):** Ferramentas consistentes (`browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`) para todos os agentes.
- **[Hosts remotos via SSH](../../docs/operations/ssh-hosts-ubuntu.md):** Conecte máquinas Ubuntu 24.04 via SSH e execute agentes onde o código reside.
- **[Controle de código e revisões](../../docs/contracts/source-control.md):** Revise diffs inline, execute revisões multi-agente e crie commits e PRs sem trocar de app.
- **[Privacidade e Keychain](../../docs/architecture/security.md):** Modo local completo com `EXEC_OSS_MODE=true`; chaves no Keychain do macOS, logs redigidos automaticamente, suporte a `DO_NOT_TRACK=1` e pacote zip de diagnóstico redigido localmente.

---

## Agentes compatíveis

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
  <kbd>+ qualquer agente ACP / CLI</kbd>
</p>

---

## Instalação

### macOS — Apple Silicon & Intel

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

- **[Baixar de execlabs.tech](https://execlabs.tech/desktop)**
- Downloads diretos: [macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [Todas as versões](https://github.com/exec-labs-hq/exec/releases/latest)

> **Nota para download manual de DMG:** O Exec ainda não é notarizado pela Apple. Use o instalador via terminal acima ou execute `xattr -dr com.apple.quarantine /Applications/Exec.app` após copiar para Aplicativos.

---

## Como funciona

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

- Veja o mapa completo de módulos e contratos em [`docs/INDEX.md`](../../docs/INDEX.md) e [`docs/ARCHITECTURE.md`](../../docs/ARCHITECTURE.md).

## Desenvolvimento

```bash
make install            # instalar dependências
cp .env.example .env    # EXEC_OSS_MODE=true para rodar localmente sem conta
make engine             # compilar exec-audiod
make dev                # iniciar Postgres, API, Vite e app desktop
bash scripts/agents/agent-verify
```

Veja [CONTRIBUTING.md](../../CONTRIBUTING.md), [`AGENTS.md`](../../AGENTS.md) e [SECURITY.md](../../SECURITY.md).

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Contribuidores do Exec" />
</a>

## Licença

[Licença MIT](../../LICENSE).
