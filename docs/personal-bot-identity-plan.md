# Personal Bots and shared Voice

Date: 2026-11-19. Worktree: `codex/isolated-work`.
Base: `f1f73baa2686bd5cab2f0898cb725ddd9112215e` from main.

## Product contract

- Bots names the personal collection. Existing technical Task route keys, folders, resources and histories remain compatible.
- A bot owns one personal coordinator conversation, a name, description/instructions and a curated icon.
- Voice is a shared modality across Bots and Projects. The global sound preference is independent of a bot's identity; the spoken identity is Exec.
- Projects keep their existing worktree, execution, agent/model and permissions behavior.
- Bot creation asks for Name and Description, then groups Coding agent, Model and supported reasoning effort before Icon. Editing reuses the identity form and the same effort control.
- A chosen effort is applied to the device's shared model preference after successful creation or save. A cancelled or failed setup leaves that preference alone.
- The creation engine defaults to the originating composer or Voice selection. Users can change it in setup or deliberately continue with another engine from the prompt box later.
- An empty bot shows a local greeting. Setup does not start a coding agent or spend a model turn.
- The chat pane header shows the bot name. Artifact and Canvas tabs start at the top of their own pane. Questions stay in the transcript.
- Prompt destinations offer Bots and Projects. Bot composers have no Swarm controls; project-backed Home keeps its existing controls.
- Voice is enabled for new installations and preferences missing the flag. Explicit saved off values stay off; enabling does not automatically capture audio.
- Scheduling, uploaded avatars, per-bot voices and an additional bot execution service are outside this release.

```text
                   Shared Voice or typed prompt
                              |
                       Explicit destination
                       /                  \
                Personal Bot           Project
                name + icon         existing workspace
                       \                  /
                       Existing execution
```

## Storage and trust boundaries

Native code owns authentication, ownership, archive/purpose checks, validation and persistence. React holds only selection and draft state. Every IPC call uses the existing finite invocation boundary.

Migration v77 adds bounded personal appearance metadata. Migration v78 adds a bounded description and creation fingerprint. Earlier migrations and fingerprints remain unchanged. Existing histories are not rebuilt or reparented.

A canonical conversation UUID identifies a bot. The existing user-protected title is its name. Descriptions are limited to 4,000 Unicode scalar values and 16,000 bytes; names retain the 48-grapheme limit. Appearance is one of eight preset IDs, never SVG, CSS or arbitrary image data.

Native identity operations:

| Operation | Responsibility |
| --- | --- |
| `harness_personal_bot_create` | Validate the owned source scope and persist one idle private bot; exact retries reuse the requested UUID. |
| `harness_personal_identity_get` | Resolve an owned bot, including one outside the loaded page. |
| `harness_personal_identity_update` | Atomically update the active personal bot's name, description and appearance. |
| `harness_personal_destination_page` | Return bounded owned recents or indexed name matches. |

Identity updates preserve activity order and the current engine. Repeating a same-value update is a no-op. The reset-to-derived-appearance API remains compatible, but the editor no longer exposes a Reset button. Descriptions are loaded in detail, not copied into every sidebar summary.

Creation fingerprints include the profile and engine. An uncertain retry with the same payload checks the same bot; editing the payload creates a new request identity. An identical retry after a later profile edit returns the edited canonical identity rather than overwriting it.

The first real send starts an explicitly configured idle bot. Concurrent first sends reuse the same attachment. A failed initial attachment can retry after confirmed cleanup; a genuinely lost earlier session cannot silently become a fresh session.

Native send and steering paths add the bot name/instructions as structured context while preserving the visible question and retry fingerprints. Changing a Bot's agent or model updates that same owned conversation; its ID, scope, profile and visible ledger remain unchanged. The replacement attachment receives bounded quoted recent visible history on its next normal request. Active or unsettled work must finish or be stopped before changing the engine. Project chats and legacy task chats retain the existing New chat / Keep this chat confirmation and immutable binding behavior.

## UI boundaries

| Module | Responsibility |
| --- | --- |
| `components/BotAvatar.tsx` and `styles/bot-avatar.css` | Pure token-based SVG marks with stable eye geometry and distinct shells. |
| `features/tasks/components/BotSetupForm.tsx` | Shared accessible Name, Description and Icon fields. |
| `BotSetupDialog.tsx`, `CreateBotDialog.tsx`, `PersonalIdentityEditor.tsx` | Shared dialog presentation and the separate create/edit actions. |
| `BotCreationProvider.tsx`, `usePersonalBotCreation.ts` | One account-owned draft, stable retry request, pending guard and origin-aware completion. |
| `BotCreationEnginePicker.tsx`, `useBotCreationModels.ts` | Shared design-system selectors and finite account/scope/agent-scoped model discovery. |
| `BotWelcome.tsx`, `PersonalBotHeader.tsx` | Local idle greeting and compact persistent identity. |
| `SidebarCollapsedBotsRail.tsx` | Individual bot navigation, real scrolling/paging and keyboard access with an invisible native scrollbar. |
| `BotProjectPicker.tsx`, `useConsolePromptDestination.tsx` | Explicit prompt destination navigation and unsent-draft transfer. |
| `usePersonalBotIdentity.ts`, `personal-identity-changes.ts` | Account-owned detail reads and live invalidation after profile saves. |

Setup uses compact inline agent/model controls that follow the prompt toolbar, with accessible hidden labels and dialog-aware menus. A null model selection is shown as Default model, since the coding agent resolves its own default; a named selection persists that exact model ID.

Model discovery runs only while setup is open. Inventory-provided models are reused; missing catalogs use one finite request with explicit retry and effect-lifetime guards. Loading, failure and unavailable selected models prevent Create. Closing setup releases its state. There is no catalog polling or process per bot.

A repeated Create intent cannot replace an existing draft, reset readiness during Save or strand a failed request. Account changes discard drafts, readiness and pending UI effects. Late responses from a previous account cannot select or open a bot.

Prompt destination changes preserve the latest unsent text and attachments only after navigation succeeds. Declined navigation does not transfer or submit a draft. Account and target checks guard late completions. Transfer IDs cannot collide with ordinary composer-prefill IDs.

## Voice destinations and controls

The Voice destination is independent of the page being viewed and independent of the typed prompt destination. Opening a bot, project or Settings cannot redirect a live call.

Every admitted request captures its account epoch, destination revision and conversation. Results, Open, stop and steering keep that owner after navigation or selection changes. A late creation result cannot replace a newer destination choice. Missing, archived, foreign or unavailable explicit targets fail visibly without sending to another bot.

Explicit Create bot opens setup. The compatibility New bot Voice admission path remains idempotent for existing callers: opening Voice alone creates nothing, and first admitted work owns its creation ticket.

The selected bot's resolved icon owns the animated status mark in floating, expanded and collapsed Voice controls. It reuses the shared blink, wink, gaze and head-tilt sequence, with reduced gaze distance for its visor. Projects and the unconfigured New bot destination retain the original shared mascot. The secondary destination row has only the name and chevron; picker rows still show bot or folder icons. Pickers group Bots and Projects and offer Create bot through the shared setup flow. The selected off-page bot is resolved directly without fetching all history.

Destination DTOs remain separate from generic agent/model choices. The bounded companion allowance is 31 project rows, 16 personal rows and one compatibility entry, preserving the selected member of either group. Agent/model/effort limits do not change. Native rejects forged or unoffered choices.

Spoken selection uses indexed, bounded native name lookup. Ambiguous or truncated matches ask for clarification rather than guessing. `switch_destination` is canonical; `switch_project` and Task aliases remain compatible. Late lookups cannot overwrite a newer account or destination.

The floating Voice pill follows the pre-feature main layout: one 48px-high rounded row inside a 388x64 native window, animated status mark on the left, two compact text lines, and circular agent, effort, mute and end controls on the right. The effort button uses main's signal bars and opens the shared effort and model panels. Destination text and chevron occupy the secondary text dropdown. Talk-key hints must not hide destination access. Native drag, click-to-open, configuration feedback and error/lesson cues remain intact. Home retains its original prompt page and explicit Create bot actions open setup.

The expanded sidebar also follows main: status mark, status and call controls above, with the destination dropdown at the lower left and the agent and signal-bar buttons at the lower right. The collapsed sidebar keeps main's status-mark expansion button followed by Mute and End. Expansion reveals destination and engine choices. Menus escape sidebar clipping and stay within the viewport. Needs you uses the existing worktree attention icon at the row's flex end. Voice sound settings use short names and a neutral waveform. Provider IDs and stored selections are preserved.

## Reliability and footprint

- New files stay below 300 lines and feature logic stays in its owning layer; cross-feature consumers use public barrels.
- SQLite queries, destination payloads, request queues and retries are bounded. Summaries exclude full transcripts and bot descriptions.
- No additional daemon, voice engine, WebView, model dependency or idle polling is introduced. Only the active Voice mark animates; ordinary bot rows, picker rows and setup icons stay static.
- Async reads/writes are guarded by account, scope, mount/session and request ownership. Subscriptions and preview processes are cleaned up deterministically.
- Existing archive/restore/delete and legacy non-personal Task behavior remains compatible.
- Shared Voice settings/sample text uses Exec. Updated server-generated sample narration requires the API change to be deployed separately.

## Verification record

The user explicitly requested focused checks and excluded full `agent-verify`. No full-suite result is claimed.

Focused native regressions cover setup validation/idempotency, profile persistence, migration fingerprints, context injection, simultaneous first start, failed attachment recovery, engine continuation and preserved resume-capacity behavior. Generated schemas, operation inventories and protocol version use the official generator.

Focused renderer regressions cover account-owned creation/retries, repeated Create intents, model catalogs and stale responses, editor conflicts/invalidation, prompt draft/navigation handoff, off-page selected bots, disabled bot Swarm controls, local greeting and warm-start behavior, collapsed rail access, and Voice selection/control behavior.

Desktop incremental typechecking, targeted lint, line budgets and whitespace checks supplement those tests. Real production React components are rendered inside AppTheme with representative dummy data for dark/light modal, selectors, rail, greeting and floating Voice visual QA. These captures are local browser component checks, not a signed-in native microphone session.

The animated bot status-mark follow-up passed 54 focused component tests after demonstrating six failures before the fix. Browser checks confirmed exact preset changes across all three layouts, the original project mascot, text-only destination triggers, static setup icons, shared animation names and bounded gaze movement. Fresh dark/light create/edit and open destination/model selector screenshots were retained; temporary sources, tabs and their preview server were removed.

Edit bot exposes the bound model's reasoning effort from both the workspace header and sidebar. The canonical owned identity supplies the agent, scope and model, so browsing another project cannot change which catalog the editor reads. Supported options are discovered only while editing, with finite requests, explicit retry and account/lifetime guards. Effort stays staged until Save, and a failed identity save or Cancel never changes it. Effort-only saves skip native identity mutations. The preference uses the existing model store shared by the composer and Voice; the modal explains that its scope is this model on this device across bots and projects.

The destination picker follow-up moves padding inside row groups so header, group and footer dividers reach the panel edges. Create bot remains a separate padded action. Both Voice and prompt destination pickers retain their existing selection, bounded scrolling and create behavior. Focused regressions cover effort-only commit ordering, failed and stale saves, account and bot changes, catalog retry, both editor entry points, edge-to-edge separators and the project-only menu state. Real dark/light rendering of the production presentation components with local dummy data confirmed effort options, Save/reopen, Cancel and scrolled destination selection.

The same-conversation engine switch RCA and verification are recorded in `docs/bot-engine-switch-rca.md`. The native personal-only operation, optional prepared-engine send/command preconditions and companion configuration feedback are additive contracts. Models retain their exact bound selection, including native default and temporarily unavailable explicit IDs. Changes never replace a Bot with New bot. Renderer epochs fence delayed resumes and already-prepared messages; spoken acknowledgements wait for native acceptance and retain account, call and stable destination ownership.
