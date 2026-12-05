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
| `EXEC_LIVE_MODEL` / `EXEC_LIVE_ALLOWED_VOICES` | Voice model (`gemini-4-live`) and optional server voice allowlist |
| `CLERK_SECRET_KEY` | Server-only Clerk API and session-verification key |
| `CLERK_WEBHOOK_SIGNING_SECRET` | Server-only signing secret for `/v1/webhooks/clerk`; optional only during local development |
| `CLERK_AUTHORIZED_PARTIES` | Comma-separated allowlist for non-empty Clerk `azp` claims; defaults to the packaged Tauri origins, plus the local Vite origin when `ENV=development` |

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
   using `/exec-migrate up`.
4. Require a successful exit before rolling out `/exec-api` instances.
5. Run health/smoke checks, then complete the rollout.

### PostgreSQL schema version 1

This release starts PostgreSQL schema numbering at 1. Provision a fresh database
and run `/exec-migrate up` before starting the API. The optional OSS startup
migration uses the same baseline. Neither entry point changes a database
carrying the previous migration history. Keep that database or a verified
backup if its data is still needed. Use a fresh database or the documented
local database reset for development.

The checked-in `migrations/000001_baseline.sql` is generated from a private
PostgreSQL 16 instance that replays the pinned predecessor revision. From the
repository root, run `python3 services/api/scripts/generate-baseline.py --check`
to verify the artifact. Omit `--check` to regenerate it. Pass `--pg-bin DIR`
when the PostgreSQL 16 tools are not discovered automatically. This command
does not use the configured `DATABASE_URL`. The baseline cannot be rolled
back through Goose. Recovery uses the database backup.

Write production schema changes using expand/contract compatibility: add new
nullable/defaulted structures first, deploy code that can tolerate old and new
rows, backfill separately when needed, and remove obsolete structures in a
later release. Application rollback should normally roll back the API binary,
not run `down`; destructive down migrations require an explicit incident plan.
