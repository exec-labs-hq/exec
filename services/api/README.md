# Vox API

Small Go API scaffold for the hosted Vox backend. It currently exposes
`GET /hello` and initializes optional Postgres clients through `pgxpool` and
GORM when `DATABASE_URL` is set.

## Layout

```text
cmd/api/              binary entrypoint only: config, db, router, server
internal/config/      environment parsing
internal/db/          pgxpool + GORM construction
internal/http/        Chi router and HTTP handlers
```

`cmd/api` should stay thin. Go convention is to put executable entrypoints under
`cmd/<name>` and reusable application code under packages. `internal/` is a good
fit here because these packages are private to this module and should not become
an external API by accident.

## Local Run

```bash
cp ../../.env.example ../../.env
make infra
set -a
source .env
set +a
cd services/api
go run ./cmd/api
```

From `services/api` directly, the equivalent infra command is:

```bash
docker compose up -d postgres
```

That direct command uses Compose defaults unless you pass the root env file:

```bash
docker compose --env-file ../../.env up -d postgres
```

Then:

```bash
curl http://localhost:8080/hello
```

Expected response:

```json
{"message":"hi"}
```

## Environments

The service reads ordinary process environment variables:

| Variable | Purpose |
|---|---|
| `ENV` | `development`, `staging`, or `production` label for logs/config branching |
| `ADDR` | HTTP listen address, default `:8080` |
| `PORT` | Optional container-style port; used only when `ADDR` is unset |
| `DATABASE_URL` | Optional Postgres URL; when empty the service starts without DB handles |

Recommended sources:

- Local: copy the repo-root `.env.example` to repo-root `.env`; never commit
  `.env`.
- Staging: inject environment variables from CI/CD or the deployment platform.
- Production: inject environment variables from the deployment platform and put
  secret values in its secret manager.

The `.env.staging.example` and `.env.production.example` files document required
keys only. They should stay blank for secrets.

## Secrets

Do not bake secrets into the Docker image or commit filled `.env` files. For
local development, `.env` is acceptable and should remain gitignored. For
staging and production, use the runtime platform's secret mechanism and expose
only environment variables to the process.

## Root Make Targets

From the repo root:

```bash
make infra  # starts local pgvector Postgres; safe if already running
make dev    # requires healthy infra, then starts the desktop dev app
make stop   # stops local API infra containers and removes local API images
```

`make dev` intentionally checks infra instead of silently recreating it. If the
local database was removed, it prints `Run: make infra` so setup is explicit.
