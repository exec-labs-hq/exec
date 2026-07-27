# Exec

Voice-first agentic coding harness. You talk; Exec drives a real agent loop
(Anthropic or OpenAI brains) and **narrates its reasoning and actions out loud
in real time** in a calm terminal HUD. Barge in by just speaking — a Rust audio
engine with real echo cancellation means Exec never hears itself. Every session
is logged as a **NarrateBench** record — the tool is also the research
instrument.

## Repository (monorepo)

```
packages/core/     "exec-core" — the TypeScript brain + Ink terminal CLI (headless)
packages/engine/   "execd" — the Rust audio engine (duplex, AEC, VAD, turn)
apps/desktop/      the Tauri desktop app (React UI + thin Rust shell)
docs/              PLAN.md (phase plan + ledger), ARCHITECTURE.md, pitch, guide
```

**New here?** Read [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — it maps every
directory, explains how the packages wire together, and answers *"why is there a
`node_modules` inside each package?"*. The phase plan and delete/keep ledger live
in [`docs/PLAN.md`](docs/PLAN.md) — read it before structural changes.

## Architecture

```
┌────────────── clients (disposable views) ──────────────┐
│   Ink CLI (packages/core)     Tauri app (apps/desktop)  │
└──────────────────┬──────────────────────────────────────┘
      client protocol (packages/core/src/protocol/client.ts)
┌──────────────────▼──────────────────────────────────────┐
│  exec-core (TypeScript, packages/core) — headless        │
│  session + epoch/abort spine · kernel (agent loop) ·    │
│  speech scheduler · narration · STT/TTS · dialogue      │
└──────────────────┬──────────────────────────────────────┘
      engine protocol (packages/core/src/protocol/engine.ts)
┌──────────────────▼──────────────────────────────────────┐
│  execd (Rust, packages/engine) — one binary              │
│  full-duplex audio · WebRTC echo cancellation ·         │
│  instant-flush playback · Silero VAD + Smart Turn v3    │
└─────────────────────────────────────────────────────────┘
```

The engine owns **mechanism and perception facts** (echo-cancelled mic frames,
`speech_start`, `turn_end`); the core owns **decisions** (dialogue policy,
barge-in, capture). One monotonic epoch counter is the interruption spine:
barge-in bumps it and every stale utterance, event, and LLM call dies passively.

## Quickstart

```bash
# from the repo root
make install                   # installs package-local deps for core + desktop
make engine                    # build execd — needs a Rust toolchain +
                               # cmake/meson/ninja/pkg-config
                               # (macOS: brew install cmake meson ninja pkg-config)

# configure model and voice preferences (provider keys remain server-only)
cd packages/core && npx tsx src/index.tsx setup

make dev                       # sign in and use the authenticated desktop app
# standalone CLI development additionally accepts a short-lived EXEC_ACCESS_TOKEN
make exec
```

The **terminal CLI** lives in `packages/core`; run its subcommands there:

```bash
cd packages/core
npx tsx src/index.tsx doctor        # check Exec API/auth, engine, devices, models, node
npx tsx src/index.tsx --lock        # handsfree: just speak; Exec detects turn ends
npm run demo                        # synthetic loop — no deps, keys, or audio
npx tsx src/index.tsx replay f.jsonl  # narrate a recorded stream-json file
```

The **desktop app** lives in `apps/desktop` and is driven from the root
Makefile:

```bash
make dev        # env → ensure Postgres → migrations → API → Tauri/Vite/sidecar
make run        # alias for make dev
make api        # migrate, then run only the Go API
make migrate    # apply pending forward database migrations
make migrate-status  # inspect migration state
make design     # browser UI studio — pill + hub populated, no Rust/sidecar
make ui         # overlay pill alone, with a toolbar to drive every state
```

`make dev` loads the root `.env` regardless of your current shell directory,
idempotently starts the Postgres container, starts an API process owned by the
command, waits for `/health`, and stops that API when Tauri exits or you press
Ctrl-C. Docker Desktop/the Docker daemon must already be running.

Perception models (Silero VAD + Smart Turn v3, ~11 MB total) download to
`~/.exec/models` automatically on the first voice run (from `packages/core`,
`npx tsx scripts/provision-models.ts` does it explicitly, e.g. for CI).

### Using the CLI

Tap **space** to open the mic, tap again to finalize and send. While Exec is
thinking or speaking, **any key barges in** — and in handsfree mode, simply
speaking over it does the same (sustained speech, so coughs don't trigger it).
Playback flushes to silence, the in-flight turn aborts, and your first syllables
are kept via the preroll ring. Destructive actions pause for a spoken or
`[y]/[n]` confirmation. Press `l` to toggle handsfree lock, `r` for raw
reasoning, `q` to quit.

### Config (`.env`)

Development reads a single root `.env`. Provider credentials are consumed only
by the Go API/Bifrost or its server-side voice adapters; they are never loaded
by `packages/core` or the desktop sidecar. Packaged clients use the hosted Exec
service and short-lived Exec access tokens.

| Var | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | server-only completion credentials used by Bifrost |
| `EXEC_NARRATION_PROVIDER` / `EXEC_NARRATION_MODEL` | narration LLM (defaults to the brain's provider) |
| `DEEPGRAM_API_KEY` | server-only direct streaming STT credential |
| `DEEPGRAM_MODEL` / `DEEPGRAM_LANGUAGE` / `DEEPGRAM_ENDPOINTING_MS` / `DEEPGRAM_MIP_OPT_OUT` | Deepgram streaming STT config |
| `CARTESIA_API_KEY` | server-only direct TTS credential |
| `CARTESIA_VOICE_ID` / `CARTESIA_MODEL_ID` | Cartesia TTS config |
| `EXEC_ENGINE_PATH` | explicit execd binary path (default: `packages/engine/target/{release,debug}/execd`, then `PATH`) |
| `EXEC_LOCK_MODE` | start in handsfree mode (same as `--lock`) |
| `EXEC_LOCK_PREROLL_MS` | audio kept from before capture opens (default 500) |
| `EXEC_SILERO_VAD_CONFIDENCE` / `EXEC_SILERO_VAD_START_MS` / `EXEC_SILERO_VAD_STOP_MS` | engine VAD tuning |
| `EXEC_SMART_TURN_SILENCE_MS` / `EXEC_SMART_TURN_FALLBACK_MS` / `EXEC_SMART_TURN_PRE_SPEECH_MS` | engine turn-detection tuning |
| `EXEC_ASCII` / `NO_COLOR` | force ASCII glyphs / disable color |
| `VITE_DESKTOP_PERMISSION_BYPASS` | `1` enables the dev-only desktop permission bypass under Vite dev only |
| `EXEC_API_BASE_URL` | non-secret API base URL used by native and standalone clients |
| `EXEC_ACCESS_TOKEN` | optional short-lived token for standalone CLI development; native desktop auth stays memory-only |
| `EXEC_PUBLIC_URL` / `EXEC_APP_AUTH_CALLBACK_URL` / `GOOGLE_REDIRECT_URL` | fixed server and desktop auth redirects; keep `EXEC_APP_AUTH_CALLBACK_URL=exec://auth/complete` in `.env`—`make dev` safely overrides it with the native loopback receiver required by raw macOS dev executables |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | server-only Google OIDC credentials |
| `EXEC_AUTH_JWT_SECRET` / `EXEC_AUTH_COOKIE_HASH_KEY` / `EXEC_AUTH_COOKIE_BLOCK_KEY` | server-only signing/encryption secrets |
| `ENV` / `ADDR` / `DATABASE_URL` | local Go API runtime config |
| `EXEC_API_PORT` / `EXEC_API_PG_PORT` / `EXEC_API_POSTGRES_*` | local Docker Compose API/Postgres config |

Only `VITE_*` variables are bundled into the desktop browser UI. Keep provider
client secrets, backend credentials, refresh tokens, and session secrets out of
`VITE_*`; production OAuth exchange and session issuing belong in the API.

Missing pieces degrade instead of crash: no ElevenLabs key → answers are text
only; no execd binary → keyboard-only mode with a build hint; no models →
push-to-talk works, handsfree waits for the download.

## Tests & build

From the repo root:

```bash
make verify      # core gate: typecheck + lint + tests + engine tests
make test        # TS tests only (node:test via tsx)
make engine-test # Rust engine tests only (cargo)
make typecheck
make lint
make engine      # release execd binary
make build       # build core + desktop frontend
```

`docs/PLAN.md §8` lists the live checks only a human can run (echo cancellation
on open speakers, barge-in feel, handsfree endpointing quality).
