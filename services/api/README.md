# Exec API

Go API for the hosted Exec backend. It initializes shared Postgres clients and
uses an internal Bifrost service for provider-neutral cloud inference. Bifrost
is not published to the host; provider credentials stay server-side.

## Layout

```text
cmd/api/              binary entrypoint only: config, db, router, server
internal/config/      environment parsing
internal/db/          pgxpool + GORM construction
internal/http/        Chi router and HTTP handlers
internal/users/       explicit product-user lifecycle repositories
internal/auth/        identities, login codes, and session repositories
migrations/           embedded, ordered Goose SQL migrations
```

`cmd/api` should stay thin. Go convention is to put executable entrypoints under
`cmd/<name>` and reusable application code under packages. `internal/` is a good
fit here because these packages are private to this module and should not become
an external API by accident.

## Local Run

From the repository root, the normal path is one command after infra exists:

```bash
cp .env.example .env   # first setup only; fill the required values
make dev               # ensure DB → migrate → API readiness → desktop stack
```

To run only the API from the root:

```bash
make api
```

Both commands load the root `.env`; you do not need to source it manually.

From `services/api` directly, the equivalent infra command is:

```bash
docker compose up -d postgres bifrost-db-init bifrost
```

That direct command uses Compose defaults unless you pass the root env file:

```bash
docker compose --env-file ../../.env up -d postgres bifrost-db-init bifrost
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
| `ENV` | `development`, `staging`, or `production` label for logs/config branching |
| `ADDR` | HTTP listen address, default `:8080` |
| `PORT` | Optional container-style port; used only when `ADDR` is unset |
| `DATABASE_URL` | Postgres URL; optional only when auth is disabled in local scaffold mode |
| `BIFROST_BASE_URL` | Internal Bifrost origin, default `http://bifrost:8080` in Compose |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Server-only Bifrost provider credentials |
| `DEEPGRAM_API_KEY` / `CARTESIA_API_KEY` | Server-only direct low-latency voice credentials |
| `DIRECT_PRICING_FILE` | Versioned exact-model pricing catalog; defaults to `pricing.json` for host runs and `/pricing.json` in the API image |
| `EXEC_EXEC_PUBLIC_URL` / `EXEC_EXEC_APP_AUTH_CALLBACK_URL` | Fixed API origin and packaged `exec://auth/complete` handoff. Root `make dev` overrides the latter with the fixed `127.0.0.1:47821` native callback because macOS cannot register a raw `tauri dev` executable with LaunchServices. |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URL` | Server-only Google OIDC configuration |
| `EXEC_EXEC_AUTH_JWT_SECRET` | HS256 key, at least 32 bytes |
| `EXEC_EXEC_AUTH_COOKIE_HASH_KEY` / `EXEC_EXEC_AUTH_COOKIE_BLOCK_KEY` | Protected flow-cookie keys; block key is exactly 32 bytes |

Recommended sources:

- Local: copy the repo-root `.env.example` to repo-root `.env`; never commit
  `.env`.
- Staging: inject environment variables from CI/CD or the deployment platform.
- Production: inject environment variables from the deployment platform and put
  secret values in its secret manager.

The `.env.staging.example` and `.env.production.example` files document required
keys only. They should stay blank for secrets.

Direct-provider prices live in `services/api/pricing.json`, keyed by exact model.
Character-priced Cartesia profiles and credit-priced profiles are different
modes and cannot share rates. For Sonic-3.5, configure the current contract's
`credits_per_million_characters` and `effective_usd_per_credit`; until then its
dollar cost is deliberately unavailable. Price changes require a new catalog
`version`/`effective_at` and an API restart.

## Secrets

Do not bake secrets into the Docker image or commit filled `.env` files. For
local development, `.env` is acceptable and should remain gitignored. For
staging and production, use the runtime platform's secret mechanism and expose
only environment variables to the process.

## Root Make Targets

From the repo root:

```bash
make infra           # start local Postgres + Bifrost; safe if already running
make dev             # ensure DB, migrate, start/wait for API, run desktop
make api             # migrate and run only the API
make migrate         # forward-only local migration
make migrate-status  # inspect local migration state
make stop            # stop local containers and remove local API images
```

`make dev` idempotently runs Compose for Postgres, so a missing local container
or volume is created automatically; Docker itself must already be running. It
then applies forward migrations because the local database and application are
one developer-owned unit. Ctrl-C stops the API/desktop processes but leaves the
Postgres container running for fast subsequent starts; `make stop` removes it.

## Deployment Migration Contract

Production deliberately does **not** run migrations inside API startup. Use one
ordered deployment step:

1. Build one immutable API image. It contains `/exec-api` and `/exec-migrate`.
2. Back up the database according to the environment's normal policy.
3. Run exactly one migration job using that image and production secrets,
   overriding the image entrypoint/command with: `/exec-migrate up`.
4. Require a successful exit before rolling out `/exec-api` instances.
5. Run health/smoke checks, then complete the rollout.

Write production schema changes using expand/contract compatibility: add new
nullable/defaulted structures first, deploy code that can tolerate old and new
rows, backfill separately when needed, and remove obsolete structures in a
later release. Application rollback should normally roll back the API binary,
not run `down`; destructive down migrations require an explicit incident plan.
