# Exec API

Go API for the hosted Exec backend. It initializes shared Postgres clients and
mints ephemeral client secrets for realtime speech-to-speech. Provider
credentials stay server-side and are never published to the host.

## Layout

```text
cmd/api/              binary entrypoint only: config, db, router, server
internal/config/      environment parsing
internal/db/          pgxpool + GORM construction
internal/http/        Chi router and HTTP handlers
internal/users/       explicit product-user lifecycle repositories
migrations/           embedded, ordered Goose SQL migrations
```

`cmd/api` should stay thin. Go convention is to put executable entrypoints under
`cmd/<name>` and reusable application code under packages. `internal/` is a good
fit here because these packages are private to this module and should not become
an external API by accident.

## Local Run

From the repository root, the normal path is one command:

```bash
cp .env.example .env   # first setup only; fill the required values
make dev               # start Postgres, API, and Desktop in one foreground terminal
```

To run only the API from the root:

```bash
make api
```

Both commands load the root `.env`; you do not need to source it manually.

From `services/api` directly, the equivalent infra command is:

```bash
docker compose up -d postgres
```

That direct command uses Compose defaults unless you pass the root env file:

```bash
docker compose --env-file ../../.env up -d postgres
```

Useful root migration commands:

```bash
make migrate         # apply every pending forward migration
make migrate-status  # show applied/pending versions
```

If you are already inside `services/api`, the root environment file is
`../../.env`, not `.env`:

```bash
set -a; source ../../.env; set +a
go run ./cmd/migrate status
```

`cmd/migrate` also accepts `down` and `version`, but `down` is intentionally not
a normal Make target: rollback migrations can destroy data and require explicit
operator judgment.

Then:

```bash
curl http://localhost:8080/health
```

Expected response:

```json
{"status":"ok"}
```

## Environments

The service reads ordinary process environment variables:

| Variable | Purpose |
|---|---|
| `ENV` | `development`, `staging`, or `production`. Any value other than `development` makes logs JSON on stdout |
| `EXEC_LOG_LEVEL` | `debug`, `info`, `warn`, or `error`; default `info`. An unknown value falls back to `info` |
| `ADDR` | HTTP listen address, default `:8080` |
| `PORT` | Optional container-style port; used only when `ADDR` is unset |
| `DATABASE_URL` | Postgres URL; optional only when auth is disabled in local scaffold mode |
| `GOOGLE_GEMINI_API_KEY` | Server-only Google Gemini API key for `/v1/voice/live` and `/v1/voice/preview` (`GEMINI_API_KEY` / `GOOGLE_API_KEY` aliases) |
| `EXEC_LIVE_MODEL` / `EXEC_LIVE_ALLOWED_VOICES` | Voice model (`gemini-3.8-live`) and optional server voice allowlist |
| `CLERK_SECRET_KEY` | Server-only Clerk API and session-verification key |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Server-only signing secret for `/v1/webhooks/clerk`; optional only during local development |
| `CLERK_AUTHORIZED_PARTIES` | Comma-separated allowlist for non-empty Clerk `azp` claims; defaults to packaged Tauri and local Vite origins |

Recommended sources:

- Local: copy the repo-root `.env.example` to repo-root `.env`; never commit
  `.env`.
- Staging: inject environment variables from CI/CD or the deployment platform.
- Production: inject environment variables from the deployment platform and put
  secret values in its secret manager.

The `.env.staging.example` and `.env.production.example` files document required
keys only. They should stay blank for secrets.

Realtime and completion usage are priced through the hosted inference gateway.
The old direct voice-provider pricing catalog was retired; historical ledger
rows remain readable through database migrations.

## Secrets

Do not bake secrets into the Docker image or commit filled `.env` files. For
local development, `.env` is acceptable and should remain gitignored. For
staging and production, use the runtime platform's secret mechanism and expose
only environment variables to the process.

## Root Make Targets

From the repo root:

```bash
make infra           # start local Postgres; safe if already running
make dev             # start the full local stack with labeled foreground diagnostics
make api             # migrate and run only the API
make migrate         # forward-only local migration
make migrate-status  # inspect local migration state
make stop            # stop local Exec development, containers, and local API images
```

`make dev` idempotently runs Compose for Postgres, so a missing local container
or volume is created automatically; Docker itself must already be running.
It waits for the Compose health check, applies forward migrations, then starts
the API and Desktop in the current terminal with timestamped owner labels.
Ctrl-C stops the foreground API and Desktop process trees but leaves Postgres
running, which keeps database evidence available for investigation.
Run `make stop` to gracefully stop standard local Exec development processes from this checkout, then remove the Postgres container and local API image.

## Deployment Migration Contract

Production deliberately does **not** run migrations inside API startup. Use one
ordered deployment step:

1. Build one immutable API image. It contains `/exec-api` and `/exec-migrate`.
2. Back up the database according to the environment's normal policy.
3. Run exactly one migration job using that image and production secrets,
   overriding the image entrypoint/command with: `/exec-migrate up`.
4. Require a successful exit before rolling out `/exec-api` instances.
5. Run health/smoke checks, then complete the rollout.

### Cloud Loop retirement: migration 000027

This release removes the cloud Loop endpoints and projection writers. Migration
000027 intentionally retains `loops` and `loop_run_summaries`, including rows,
indexes, and constraints. Migration-first rolling deployment remains compatible
with older API instances, and rolling the application back does not require a
schema rollback. `000027` Up and Down are compatibility checkpoints with no
schema or data changes. This does not make other down migrations data-safe.

Keep the tables throughout the rollback window. A later, separately reviewed
numbered migration may remove them only after every older API instance, worker,
and projection writer has been drained and cannot restart. Before that change,
record the retention decision, take and verify a restorable backup of the
projected data and schema, and define the restore procedure if an older binary
must return. An empty-schema Down is not a data rollback. Until that decision,
retain these tables; the local Loop runtime does not read or write them.

### Breaking releases: migrations 000019 to 000025

The inference gateway and usage-ledger redesign is **not** expand/contract compatible with the previous API binary.
Migration 000022 drops and renames `inference_requests` columns (`request_id`, `path`, `cost_status`, the token and cost columns, `provider_usage`) that the previous binary's realtime usage writer and usage summaries still name.
Against the new schema, an old instance fails every usage write and read, and rolling the binary back after the migration leaves usage broken until the new binary returns.
So this release must not use the ordinary migration-first rolling rollout above.
Use a drain-and-migrate release instead:

1. Take the backup, then stop every old API instance (or route traffic away from them).
2. Run `/exec-migrate up`, and require a successful exit.
3. Start the new instances and run the smoke checks.
4. Rollback is restoring the backup, not running `down` and not redeploying the old binary. The 000019 to 000023 `down` migrations refuse to run while gateway rows exist, on purpose.

If this release must reach a database that live traffic is using, do not ship it as is.
Split 000022 into an expand release that keeps the old columns writable and readable next to the new ones, and a later contract release that drops them, with database tests that run the previous binary's SQL against the new schema.

Write production schema changes using expand/contract compatibility: add new
nullable/defaulted structures first, deploy code that can tolerate old and new
rows, backfill separately when needed, and remove obsolete structures in a
later release. Application rollback should normally roll back the API binary,
not run `down`; destructive down migrations require an explicit incident plan.
