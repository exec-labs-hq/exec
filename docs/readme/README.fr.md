<h1 align="center">
  <a href="https://execlabs.tech/desktop"><img src="../../apps/desktop/src-tauri/icons/128x128@2x.png" alt="Exec" width="64" valign="middle" /></a> Exec
</h1>

<p align="center">
  <a href="https://github.com/exec-labs-hq/exec"><img src="https://img.shields.io/github/stars/exec-labs-hq/exec?style=flat&amp;label=%E2%98%85&amp;color=7C8AFF" alt="Étoiles GitHub" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases"><img src="https://img.shields.io/github/downloads/exec-labs-hq/exec/total?style=flat&amp;label=downloads&amp;color=7C8AFF" alt="Téléchargements totaux" /></a>
  <a href="https://github.com/exec-labs-hq/exec/releases/latest"><img src="https://img.shields.io/github/v/release/exec-labs-hq/exec?style=flat&amp;label=release&amp;color=1f2937" alt="Dernière version" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-7C8AFF?style=flat" alt="Licence : MIT" /></a>
  <a href="../../CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg?style=flat" alt="PRs bienvenues" /></a>
  <img src="https://img.shields.io/badge/macOS%20%C2%B7%20Apple%20Silicon%20%26%20Intel-4493F8?style=flat-square" alt="Plateforme : macOS Apple Silicon et Intel" />
</p>

<p align="center">
  <sub><a href="../../README.md">English</a> · <a href="README.zh-CN.md">中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a> · <b>Français</b> · <a href="README.pt.md">Português</a> · <a href="README.tr.md">Türkçe</a> · <a href="README.ru.md">Русский</a> · <a href="README.uk.md">Українська</a></sub>
</p>

<h2 align="center">L'espace de travail piloté par la voix pour vos agents de code.</h2>

<p align="center">
  Open source et natif sur macOS. Utilisez vos propres agents — Claude Code, Codex, Pi, OpenCode ou Antigravity CLI — parlez depuis n'importe quelle app, lancez des essaims en parallèle dans des Git worktrees isolés et travaillez avec un vrai terminal, navigateur, canevas de design et éditeur vidéo.
</p>

<h3 align="center"><a href="https://execlabs.tech/desktop"><ins>Télécharger Exec</ins></a> &nbsp;·&nbsp; <a href="#installation"><ins>Installer via Terminal →</ins></a></h3>

<p align="center">
  <img src="../../docs/assets/readme-hero.jpg" alt="Exec Desktop sur macOS avec bulle vocale active, Git worktrees isolés et Claude Code vérifiant son correctif" width="960" />
</p>

## Fonctionnalités

<table>
<tr>
<td width="50%" valign="middle">

### Parlez depuis n'importe quelle app

Maintenez **Option** gauche n'importe où sur votre Mac pour parler à votre agent, ou ajoutez **Command** gauche pour le mode mains libres. Le moteur audio natif en Rust (`exec-audiod`) capture la voix avec annulation d'écho et VAD, et l'agent vous répond à voix haute.

[Architecture →](../../docs/ARCHITECTURE.md) · [Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/ARCHITECTURE.md"><picture><source srcset="../../docs/assets/readme-features/voice.webp" type="image/webp"><img src="../../docs/assets/readme-features/voice.poster.jpg" alt="Appuyer sur Option gauche déclenche l'appel vocal Exec pendant que l'agent corrige et vérifie dans le navigateur" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Dictée à l'échelle du système

Maintenez **Control** gauche dans n'importe quel éditeur, navigateur ou terminal et dictez. Exec transcrit un texte technique propre directement au curseur et garde l'historique en local.

[Desktop →](../../docs/architecture/desktop.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/desktop.md"><picture><source srcset="../../docs/assets/readme-features/dictation.webp" type="image/webp"><img src="../../docs/assets/readme-features/dictation.poster.jpg" alt="Dictée technique directe au curseur via Control gauche" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Chaque agent côte à côte

Exécutez Claude Code, Codex, Pi, OpenCode, Antigravity CLI, Cursor, Copilot et d'autres dans une même console. Chaque tâche dispose de son propre Git worktree isolé afin d'éviter tout conflit d'édition.

[Système →](../../docs/architecture/system.md) · [Sécurité →](../../docs/architecture/security.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/system.md"><picture><source srcset="../../docs/assets/readme-features/agents.webp" type="image/webp"><img src="../../docs/assets/readme-features/agents.poster.jpg" alt="Claude Code, Codex et Pi s'exécutant en parallèle dans des worktrees isolés" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Orchestration d'essaims d'agents

Confiez une tâche complexe à un agent coordinateur. Il découpe le travail entre plusieurs agents dans des worktrees isolés via les outils MCP d'orchestration et centralise les résultats.

[Délégation →](../../docs/architecture/delegation/README.md) · [Contrat →](../../docs/contracts/orchestration.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/delegation/README.md"><picture><source srcset="../../docs/assets/readme-features/swarm.webp" type="image/webp"><img src="../../docs/assets/readme-features/swarm.poster.jpg" alt="Un coordinateur répartissant un travail entre quatre workers dans des worktrees isolés" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Bots personnels

Des agents persistants en dehors de tout dépôt, déclenchés à la demande ou selon un planning. Ils travaillent en arrière-plan et vous préviennent dans leur propre fil lorsqu'ils ont besoin de vous.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/bots.webp" type="image/webp"><img src="../../docs/assets/readme-features/bots.poster.jpg" alt="Liste des bots personnels gérant le tri et les vérifications automatiques" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Exec Canvas

Concevez vos interfaces à côté de votre discussion sur un canevas programmable infini. Les agents créent des écrans éditables via 24 outils MCP, vérifient le rendu par capture, importent des fichiers `.fig` / `.pen` et exportent en JSX / Tailwind.

[Design System →](../../docs/architecture/design-system.md) · [MCP externe →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/canvas.webp" type="image/webp"><img src="../../docs/assets/readme-features/canvas.poster.jpg" alt="Vue scindée avec conversation à gauche et écrans éditables sur Exec Canvas à droite" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Éditeur vidéo intégré

Montez des vidéos produit et des animations grâce au chat IA ancré sur une timeline multipiste. Demandez un montage, laissez l'agent placer clips, titres et audio, prévisualisez et exportez.

[MCP externe →](../../docs/contracts/external-mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/external-mcp.md"><picture><source srcset="../../docs/assets/readme-features/editor.webp" type="image/webp"><img src="../../docs/assets/readme-features/editor.poster.jpg" alt="Timeline vidéo multipiste d'Exec lisant un teaser généré via le chat de l'éditeur" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Navigateur piloté par les agents

Les agents ouvrent votre app locale dans le navigateur intégré pour vérifier le rendu responsive et capturer n'importe quel élément du DOM directement vers le chat.

[Contrat MCP →](../../docs/contracts/mcp.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/mcp.md"><picture><source srcset="../../docs/assets/readme-features/browser.webp" type="image/webp"><img src="../../docs/assets/readme-features/browser.poster.jpg" alt="Navigateur intégré vérifiant la mise en page mobile et l'inspecteur DOM" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Terminaux PTY natifs

Lancez vos CLI et serveurs locaux dans de vrais terminaux PTY qui partagent exactement le même Git worktree et les mêmes fichiers que vos conversations.

[Contrat IPC →](../../docs/contracts/ipc.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/ipc.md"><picture><source srcset="../../docs/assets/readme-features/terminal.webp" type="image/webp"><img src="../../docs/assets/readme-features/terminal.poster.jpg" alt="Codex CLI dans un terminal PTY natif partageant le même worktree" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Plans en Markdown

Suivez chaque chantier sur un tableau visuel adossé aux fichiers Markdown de votre dépôt, de la planification à la revue jusqu'à la livraison.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/loops-and-plans.md"><picture><source srcset="../../docs/assets/readme-features/plans.webp" type="image/webp"><img src="../../docs/assets/readme-features/plans.poster.jpg" alt="Tableau des plans alimenté par des checklists Markdown" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Mémoire locale

Les agents enregistrent vos préférences et enseignements sous forme de notes Markdown locales (`~/exec/memory/personal/`) avec recherche rapide et aperçu des modifications avant sauvegarde.

[Mémoire →](../../docs/architecture/memory.md)

</td>
<td width="50%">
  <a href="../../docs/architecture/memory.md"><picture><source srcset="../../docs/assets/readme-features/memory.webp" type="image/webp"><img src="../../docs/assets/readme-features/memory.poster.jpg" alt="Vue Mémoire locale avec recherche rapide et aperçu avant validation" width="100%" /></picture></a>
</td>
</tr>
<tr>
<td width="50%" valign="middle">

### Boucles autonomes (Loops)

Planifiez des contrôles récurrents ou des objectifs autonomes : l'agent enquête, réessaie, lance les tests dans son worktree et revient vers vous dès que l'objectif est atteint.

[Loops &amp; Plans →](../../docs/architecture/loops-and-plans.md) · [Contrat →](../../docs/contracts/loops.md)

</td>
<td width="50%">
  <a href="../../docs/contracts/loops.md"><picture><source srcset="../../docs/assets/readme-features/loops.webp" type="image/webp"><img src="../../docs/assets/readme-features/loops.poster.jpg" alt="Console Loops suivant les tâches autonomes Achieved et Needs you" width="100%" /></picture></a>
</td>
</tr>
</table>

**Inclus également :**

- **[Serveur MCP externe](../../docs/contracts/external-mcp.md) :** Connectez Cursor, Antigravity ou Claude Code aux outils Canvas et Vidéo d'Exec en stdio MCP (démarrage automatique si fermé, approbation par espace de travail).
- **[Artefacts interactifs](../../docs/architecture/intelligent-ui.md) :** Rapports HTML interactifs, schémas et tableaux de bord isolés en sandbox à côté de la discussion avec historique immuable.
- **[Hub d'outils MCP unifié](../../docs/contracts/mcp.md) :** Outils partagés (`browser_*`, `computer_*`, `canvas_*`, `artifact_*`, `memory_*`, `loop_*`) disponibles pour chaque agent.
- **[Hôtes distants SSH](../../docs/operations/ssh-hosts-ubuntu.md) :** Connectez des machines Ubuntu 24.04 via SSH et exécutez vos agents là où se trouve votre code.
- **[Gestion Git et revues multi-agents](../../docs/contracts/source-control.md) :** Inspectez les diffs, lancez des revues croisées multi-agents et préparez vos commits et PR dans la même fenêtre.
- **[Confidentialité &amp; Keychain](../../docs/architecture/security.md) :** Fonctionnement 100 % local avec `EXEC_OSS_MODE=true` ; secrets stockés dans le Trousseau macOS, logs expurgés automatiquement, `DO_NOT_TRACK=1` supporté et export zip anonymisé via **Settings &gt; Privacy &amp; Data &gt; Report a problem**.

---

## Agents pris en charge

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
  <kbd>+ tout agent ACP / CLI</kbd>
</p>

---

## Installation

### macOS — Apple Silicon & Intel

Méthode recommandée (détecte automatiquement `arm64` ou `x86_64`, vérifie l'archive, installe `/Applications/Exec.app` et lance l'app) :

```bash
curl -fsSL https://execlabs.tech/install.sh | sh
```

_Ou téléchargement direct :_

- **[Télécharger sur execlabs.tech](https://execlabs.tech/desktop)**
- Images DMG : [macOS Apple Silicon (`arm64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-arm64.dmg) · [macOS Intel (`x86_64`)](https://github.com/exec-labs-hq/exec/releases/latest/download/Exec-macOS-x86_64.dmg) · [Toutes les versions](https://github.com/exec-labs-hq/exec/releases/latest)

> **Note pour l'installation manuelle via DMG :** Les builds ne sont pas encore notariés par Apple. Privilégiez la commande ci-dessus, ou exécutez `xattr -dr com.apple.quarantine /Applications/Exec.app` (ou **Réglages Système → Confidentialité et sécurité → Ouvrir quand même**) après la copie dans Applications.

---

## Fonctionnement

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

- L'**UI** est non fiable ; elle affiche uniquement les écrans et appelle l'hôte via IPC typé.
- L'**hôte Rust** (`apps/desktop/src-tauri`) possède l'état, les secrets du Trousseau macOS, les permissions et chaque processus enfant.
- Le **harness host** (`packages/core`) unifie les protocoles des agents dans un flux d'événements commun.
- Les agents rappellent Exec via le **hub MCP**.
- L'**API cloud** (`services/api`) est optionnelle ; avec `EXEC_OSS_MODE=true` tout tourne en local.

### Structure du dépôt

| Chemin | Rôle |
| :--- | :--- |
| `apps/desktop/ui` | Interface console React (`features/`) |
| `apps/desktop/src-tauri` | Hôte desktop Rust et crates internes |
| `apps/desktop/native` | Helpers Swift natifs pour média et notifications |
| `packages/core` | Harness host, adaptateurs d'agents, relais MCP et runtime vocal |
| `packages/engine` | `exec-audiod`, moteur audio Rust basse latence (CoreAudio, AEC, VAD) |
| `packages/studio` | Moteur Exec Canvas et hôte headless |
| `packages/editor` | Modèle de l'éditeur vidéo, compilateur de timeline et kit motion |
| `services/api` | API cloud optionnelle (Go, Postgres) |
| `docs` | Architecture et contrats — voir [`docs/INDEX.md`](../../docs/INDEX.md) |

---

## Développement

Nécessite macOS, Node.js 20+, Rust stable, Go 1.26+, Docker et `brew install cmake meson ninja pkg-config`.

```bash
make install            # installer les dépendances
cp .env.example .env    # EXEC_OSS_MODE=true pour exécuter sans compte hébergé
make engine             # compiler le moteur audio natif (exec-audiod)
make dev                # démarrer Postgres, API, Vite et l'application desktop
```

Exécutez `bash scripts/agents/agent-verify` avant d'ouvrir une pull request. Voir [CONTRIBUTING.md](../../CONTRIBUTING.md) et [`AGENTS.md`](../../AGENTS.md).

---

## Communauté &amp; Support

- **Bugs &amp; idées :** Ouvrez une issue dans **[GitHub Issues](https://github.com/exec-labs-hq/exec/issues)** (ou utilisez **Settings → Privacy &amp; Data → Report a problem**).
- **Sécurité :** Voir [SECURITY.md](../../SECURITY.md).
- **Soutenir le projet :** Ajoutez une **[Star](https://github.com/exec-labs-hq/exec)** au dépôt.

<a href="https://github.com/exec-labs-hq/exec/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=exec-labs-hq/exec&amp;max=500&amp;columns=30" alt="Contributeurs d'Exec" />
</a>

## Licence

Exec est libre et open source sous [Licence MIT](../../LICENSE).
