# Exec — Implementation Guide

**What this is:** a build spec for Exec, a voice-first agent harness. Scoped to **Claude (Anthropic) as the brain**; the core is composable so other providers/extensions slot in later. UI and voice details live in companion docs (`EXEC_TypeScript_TUI_Design_and_Implementation.md`, `EXEC_Living_Orb_Visual_Design.md`); this guide covers the harness core.

**Core principle: a small kernel, everything else is a registered extension.** Providers, tools, skills, and hooks all plug into the kernel. The approval policy is not a special subsystem — it is one built-in hook in a composable pipeline.

---

## 1. Architecture — composable kernel

```
                         INK UI (orb · captions · usage ring · status)
                              ▲ state + AudioMeter
   voice in ─► STT ─► text ──►│
                              │
   ┌──────────────────────────┴───────────────────────────────────────┐
   │  KERNEL                                                            │
   │   • Agent loop                                                     │
   │   • Event bus (CanonicalEvent)                                     │
   │   • Session / context manager                                      │
   │   • Registries:  Providers · Tools · Skills · Hooks                │
   └───┬───────────┬───────────────┬───────────────┬──────────────────┘
       │           │               │               │
  ┌────▼────┐ ┌────▼────┐    ┌─────▼─────┐   ┌──────▼──────┐
  │PROVIDERS│ │  TOOLS  │    │  SKILLS   │   │   HOOKS     │  ← extensible policy
  │ claude  │ │ fs/bash │    │ SKILL.md  │   │ PreToolUse  │     + lifecycle
  │ (BYO key)│ │ git/... │    │ +manifest │   │ PostToolUse │
  │ [open]  │ │ +control│    │ composable│   │ PreCompact… │
  └─────────┘ └─────────┘    └───────────┘   └─────────────┘
       │ canonical events
       └─► NARRATION ─► TTS ─► voice out (+ AudioMeter)
       └─► TRACE LOGGER ─► JSONL (replay/eval)
```

Extensions register at startup from three sources, in order, later overriding earlier:
1. **built-in** (bundled with Exec)
2. **user** (`~/.exec/{tools,skills,hooks}/`)
3. **project** (`./.exec/{tools,skills,hooks}/`)

This single loading rule is what makes tools, skills, and hooks all composable the same way.

---

## 2. The kernel

```ts
// kernel/Kernel.ts
class Kernel {
  providers = new ProviderRegistry();
  tools     = new ToolRegistry();
  skills    = new SkillRegistry();
  hooks     = new HookRegistry();
  bus       = new EventBus();           // CanonicalEvent in, subscribers out
  context   = new ContextManager();

  async loadExtensions() {              // built-in → user → project
    for (const src of extensionSources()) {
      this.tools.registerFrom(src);
      this.skills.registerFrom(src);    // skills may register their own tools+hooks on activation
      this.hooks.registerFrom(src);
    }
  }
  async runTurn(userText: string) { /* §4 */ }
}
```

`CanonicalEvent` (the bus payload) is unchanged from prior docs: `{ sessionId, turnId, seq, ts, type, phase:'intent'|'confirmed', payload, meta }` where `type ∈ reasoning | tool_call | tool_result | assistant_text | turn_start | turn_end | permission_request | error`. The narration layer, UI, and trace logger are bus subscribers.

---

## 3. Brain provider (Claude)

Minimal interface — the extension seam. Only Anthropic is implemented now.

```ts
// providers/Provider.ts
interface Provider {
  id: string;
  listModels(): Promise<ModelInfo[]>;
  validateKey(): Promise<boolean>;
  stream(req: ChatRequest): AsyncIterable<ProviderEvent>;   // normalized toward canonical
}
// providers/anthropic.ts — uses @anthropic-ai/sdk as a thin client.
// Maps tool_use blocks → tool_call events, thinking deltas → reasoning events,
// usage → usage events. BYO key from secrets store.
```

Conversation is held in a provider-agnostic `InternalMessage[]`, so adding a provider later needs only a new `Provider` impl — no changes elsewhere.

---

## 4. Agent loop (fires hooks at lifecycle points)

```ts
async runTurn(userText: string) {
  await hooks.run('UserPromptSubmit', { text: userText });   // hook point
  ctx.messages.push({ role:'user', content:userText });
  bus.emit({ type:'turn_start' });

  for (;;) {
    const stream = provider.stream({ model: ctx.model, system: ctx.systemPrompt(),
      messages: ctx.context.window(), tools: tools.specs(), thinking:true, maxTokens:4096 });

    const calls: ToolCall[] = [];
    for await (const ev of stream) {
      if (ev.kind==='reasoning') bus.emit({type:'reasoning',phase:'intent',payload:{text:ev.text}});
      if (ev.kind==='text')      bus.emit({type:'assistant_text',phase:'confirmed',payload:{text:ev.text}});
      if (ev.kind==='tool_call'){ calls.push(ev); bus.emit({type:'tool_call',phase:'intent',payload:ev}); }
      if (ev.kind==='usage')     ctx.context.addUsage(ev);
    }
    if (calls.length===0) break;                              // final answer

    for (let call of calls) {
      const verdict = await hooks.resolvePreToolUse(call);    // ◄ composable policy (§5)
      if (verdict.decision==='deny')   { appendResult(call,{ok:false,denied:true,reason:verdict.reason}); continue; }
      if (verdict.decision==='ask')    { if(!await voiceConfirm(verdict.prompt ?? call)) { appendResult(call,{ok:false,skipped:true}); continue; } }
      if (verdict.decision==='modify') call = { ...call, args: verdict.args };

      const result = await tools.execute(call);
      await hooks.run('PostToolUse', { call, result });       // hook point
      bus.emit({ type:'tool_result', phase:'confirmed', payload:{ id:call.id, ...result } });
      ctx.messages.push(toolResultMessage(call, result));
    }
    if (ctx.context.nearLimit()) { await hooks.run('PreCompact',{}); await ctx.context.compact(); }
  }
  await hooks.run('TurnEnd', {});
  bus.emit({ type:'turn_end' });
}
```

---

## 5. Hooks — the extensible policy engine (centerpiece)

Modeled on Claude Code's hook lifecycle, but **in-process and composable**: many hooks per event, priority-ordered, results combined by a defined resolution.

### Lifecycle events
`SessionStart` · `UserPromptSubmit` · `PreToolUse` · `PostToolUse` · `PreCompact` · `TurnEnd` · `Error` · `Notification`.

### Hook interface
```ts
interface Hook {
  event: HookEvent;
  priority?: number;                       // lower runs first; default 100
  // PreToolUse hooks return a verdict; others return void.
  run(input: HookInput, ctx: Session): Promise<HookVerdict | void>;
}
type HookVerdict =
  | { decision:'allow' }
  | { decision:'deny';   reason: string }
  | { decision:'ask';    prompt?: string }   // → spoken voice confirmation
  | { decision:'modify'; args: unknown }     // rewrite tool args
  | undefined;                               // abstain
```

### PreToolUse resolution (how composition works)
Run all PreToolUse hooks in priority order, then combine:
1. **Any `deny` → deny** (first deny wins; short-circuit).
2. **`modify` results chain** — applied in order; each later hook sees prior modifications.
3. **Any `ask` (and no deny) → ask** — bubbles to voice confirmation with the (possibly modified) args; "no" becomes a skip.
4. **Else → allow.**

This makes the approval policy *just a hook*:

### Built-in hooks (all replaceable/extendable)
- **ApprovalPolicyHook** (`PreToolUse`, priority 100) — implements the voice modes (`plan | assisted | auto | manual`) and the **irreversible allowlist** (delete, push, deploy, send, install, payment, perm-change) which always returns `ask` regardless of mode. This is the only "policy" — and it's composable away or layered over.
- **WorkdirScopeHook** (`PreToolUse`, priority 10) — denies file/bash actions escaping the project root.
- **SecretsRedactionHook** (`PostToolUse`) — scrubs secrets/paths before results hit the trace logger.
- **UsageHook** (`PostToolUse`/stream) — feeds the usage ring + cost HUD.

### User/project hooks (composability in practice)
Drop a module in `~/.exec/hooks/` or `./.exec/hooks/`:
```ts
// ./.exec/hooks/protect-migrations.ts  — example user hook
export default {
  event: 'PreToolUse', priority: 50,
  async run({ call }) {
    if (call.name === 'edit_file' && /migrations\//.test(call.args.path))
      return { decision:'ask', prompt:'editing a database migration — confirm?' };
  }
} satisfies Hook;
```
Also support **shell-command hooks** (parity with Claude Code): a built-in adapter runs a configured command, passes the event as JSON on stdin, and reads a `HookVerdict` JSON from stdout — so non-JS users can extend policy too.

The irreversible-allowlist `ask` is enforced by the kernel as a floor: a user hook can add stricter checks but cannot downgrade an irreversible action below `ask`.

---

## 6. Tools (composable)

```ts
interface ToolSpec {
  name: string; description: string; schema: JSONSchema;   // zod-derived
  risk: 'safe' | 'reversible' | 'irreversible';            // read by ApprovalPolicyHook
  handler(args: unknown, ctx: Session): Promise<ToolResult>;
}
```
- **Built-in:** `read_file`, `write_file`, `edit_file`, `list_dir`, `search` (glob+grep), `bash`, `git_status/diff/commit`.
- **Control tools (built-in):** `set_model`, `get_usage`, `set_approval_mode`, `undo_last`, `load_skill`. The brain routes control by *calling* these — no router, no MCP.
- **Extension tools:** registered from user/project dirs or contributed by skills (§7).

---

## 7. Skills — composable capability packages (centerpiece)

A skill is more than markdown: it is a package that can contribute **knowledge, tools, and hooks**, and depend on other skills.

### Skill package layout
```
my-skill/
  SKILL.md          # front-matter {name, description} + instructions (progressive disclosure)
  skill.json        # manifest (below)
  tools/*.ts        # optional tools this skill contributes
  hooks/*.ts        # optional hooks this skill contributes
  resources/        # optional scripts/templates
```

### Manifest
```jsonc
// skill.json
{
  "name": "pdf",
  "description": "Read, fill, merge, split PDFs.",
  "dependencies": ["fs-utils"],     // other skills it composes with
  "tools": ["tools/fill_form.ts"],  // registered into ToolRegistry on activation
  "hooks": ["hooks/confirm_overwrite.ts"]
}
```

### Behavior
- **Discovery:** at startup, only `{name, description}` of every skill is placed in the system prompt (cheap). The body of `SKILL.md` is **not** loaded until needed.
- **Progressive disclosure:** the brain calls `load_skill(name)` → kernel reads that `SKILL.md` body into context and **activates** the package: its declared tools and hooks register into the kernel right then (composability — a skill can extend the agent's capabilities the moment it's used).
- **Dependency resolution:** activating a skill activates its `dependencies` first.
- **Override order:** project skill > user skill > built-in of the same name.
- **Sources:** bundled `skills/`, `~/.exec/skills/`, `./.exec/skills/`, and installable packages (a skill is just a folder, so it can ship via git/npm/tarball).

This is the "think big" payoff: tools, hooks, and knowledge all arrive as composable skill packages, discovered the same way, layered the same way.

---

## 8. Context management

- **Usage:** accumulate `usage` events → tokens in/out, cache, cost estimate, **context-window fullness %** (drives the orb ring).
- **Compaction:** at `nearLimit()` (e.g. >75% of the model window) fire `PreCompact`, summarize older turns into a running summary, keep recent turns + still-referenced tool results verbatim. Emit a notice so the orb can say "compacting context."
- **Window:** `context.window()` returns recent-verbatim + summary, not raw history.

---

## 9. Events, narration, voice, UI, traces (brief — unchanged)

- **Event bus** carries `CanonicalEvent`s; everything downstream subscribes.
- **Narration layer** compresses `reasoning`+`tool_*` events → faithful spoken-thought text. Faithfulness rule: assert an action done only on `tool_result(ok)`. (Detailed spec in companion docs.)
- **Voice layer:** STT → `runTurn`; narration → TTS; both mic and TTS PCM feed the `AudioMeter`.
- **UI:** the orb (state + AudioMeter); tool ticks render confirmed-only; usage ring from context fullness. (See orb doc.)
- **Trace logger:** subscribes to the bus, writes JSONL per turn (after `SecretsRedactionHook`) for replay/evaluation.

---

## 10. Onboarding (Claude)

First run, no config:
1. **Splash** (orb idle).
2. **Enter Anthropic API key** — masked input → `provider.validateKey()` (1-token test). On fail, clear retry. Key goes to the OS keychain; never logged or traced.
3. **Pick models** — `listModels()`: a **brain model** (capable) + a **narration model** (fast, e.g. Haiku-class) for the voice.
4. **Voice setup** — STT (local whisper or keyed cloud) + TTS (keyed cloud or local) + voice id; one-tap **mic test** echoing the live partial.
5. **Persist** prefs → `~/.exec/config.json`; secrets → keychain.
6. **Ready** — orb idle, "tap [space] to talk."

```
╭───────────────────────── exec setup ─────────────────────────╮
│   connect Claude (Anthropic)                                 │
│   paste your API key:  ••••••••••••••••••••••••          │
│   ⠙ verifying…                                               │
│   stored in your OS keychain · never logged or shared        │
╰───────────────────────────────────────────────────────────────╯
```
(Provider picker returns here automatically once more providers are registered — same flow, more options.)

---

## 11. Config & secrets

- **Secrets:** `keytar` (OS keychain); fallback `~/.exec/credentials` `chmod 600`. Never logged, traced, or sent anywhere but the provider API. Masked entry, alt-screen (no scrollback echo).
- **Config:** `~/.exec/config.json` — model prefs, voice prefs, default approval mode, extension paths, theme. No secrets.

---

## 12. Module structure

```
src/
  index.tsx  app.tsx
  kernel/        Kernel.ts  EventBus.ts  registries/{ProviderRegistry,ToolRegistry,SkillRegistry,HookRegistry}.ts
  providers/     Provider.ts  anthropic.ts  models.json        # [open: add openai.ts/google.ts later]
  core/          agentLoop.ts  events.ts  contextManager.ts  secrets.ts  narration.ts  traceLogger.ts  undo.ts
  hooks/         builtin/{ApprovalPolicy,WorkdirScope,SecretsRedaction,Usage}.ts  ShellHookAdapter.ts
  tools/         index.ts  fs.ts bash.ts git.ts search.ts  control.ts  skills.ts
  skills/        <bundled skill packages>
  voice/         stt.ts tts.ts audioMeter.ts
  ui/            orb / captions / usageRing / status
  onboarding/    Setup.tsx KeyEntry.tsx ModelPicker.tsx VoiceSetup.tsx
  config.ts
```

---

## 13. Dependencies

```bash
npm i @anthropic-ai/sdk keytar zod fast-glob simple-git
npm i ink react drawille simplex-noise @deepgram/sdk @elevenlabs/elevenlabs-js
npm i -D typescript tsx @types/react
# [open] add: openai @google/genai  — when more providers are registered
```
No agent framework; the loop is ours. The Anthropic SDK is used only as an API client.

---

## 14. Build order

1. **Kernel + events + registries** (empty but wired) + trace logger.
2. **Anthropic provider** + **agent loop** + 3 tools (read/edit/bash). Text-only, no hooks yet — completes a real task.
3. **Hook system** + **ApprovalPolicyHook** + WorkdirScope. Now tool use is gated and composable.
4. **Narration layer** on the bus (text in/out) + faithfulness.
5. **Voice layer** (STT + ElevenLabs) + tap-toggle + orb. End-to-end voice loop, logging traces.
6. **Onboarding** (Anthropic key → models → voice) + secrets.
7. **Control tools** + context manager (compaction, usage ring) + undo.
8. **Skills** (manifest, discovery, `load_skill`, tool/hook contribution, dependencies).
9. Lock mode (VAD, barge-in) — safety-gated, last.

After step 3 the composable core is real: a gated, hookable agent loop. After step 5 it talks. Skills and lock mode build on a stable kernel.