# Go API Gateway & Services Subsystem

Local instructions for agents working within `services/api/`.

## Architecture & Responsibilities

- `services/api/` contains the Go cloud API:
  - Authentication token verification via Clerk SDK.
  - Organization read models, membership, and invitations.
  - Usage ingestion, billing synchronization, and telemetry.
  - Inference gateway routing for cloud-hosted models.

## Directory Hierarchy & Folder Map

```text
services/api/
├── cmd/
│   ├── api/                  # Cloud API entry point (main.go)
│   └── migrate/              # Database migration CLI runner (main.go)
├── internal/                 # Private application packages
│   ├── http/                 # Chi HTTP server, middleware (auth, cors, rate limits)
│   ├── db/                   # Postgres pgx connection pool and transaction helpers
│   ├── clerkorg/             # Clerk organization and member synchronization
│   ├── clerkwebhooks/        # Clerk webhook signature verification and routing
│   ├── plans/                # Plan domain (handlers, service, database repository)
│   ├── loops/                # Loop domain (execution lifecycle, streaming)
│   ├── orchestration/        # Cross-agent workflow scheduling & states
│   ├── usage/                # Token usage recording and quota aggregation
│   ├── realtime/             # Realtime WebSocket channels & relays
│   └── users/                # User profile and account state
├── migrations/               # Numbered forward/backward SQL migrations
│   ├── 000001_users.sql ... 000013_orchestration.sql
│   └── roundtrip_test.go     # Migration up/down integrity verification
└── go.mod                    # Go module definition
```

## Where to Create New Files

1. **New API Endpoint / Cloud Capability:**
   - Place in `internal/<domain>/` (e.g. `internal/plans/`).
   - Keep files single-responsibility: `handler.go` (HTTP), `service.go` (business logic), `repository.go` (SQL).
   - Each file must stay **< 250 lines**.
2. **Database Schema Changes:**
   - Add next numbered migration in `migrations/`: `000014_<feature>.up.sql` and `000014_<feature>.down.sql`.
   - Verify with `make migrate` and `go test ./migrations/...`.
3. **HTTP Middleware:**
   - Place in `internal/http/`.
4. **Unit Tests:**
   - Collocate test files in the same package (`<file>_test.go`).

## Security & Authorization Rules

- **Authentication:** Verified Clerk session claim (`sub`) is the sole identity authority.
- **Client Input:** Never trust client-supplied user IDs, roles, or organization IDs.
- **Administration Routes:** Require signed `org_id` in JWT to match path parameter. Return `404` (not `403`) on mismatch to avoid leaking organization existence.
- **Last Admin Invariant:** The last administrator of an organization cannot be deleted or demoted. The critical section (check, Clerk mutation, Postgres write) must be locked atomically.
- Parameterize all SQL queries (`database/sql` or `pgx`). See [`docs/architecture/security.md`](../../docs/architecture/security.md).

## Modularity & File Size

- Strictly adhere to [`docs/architecture/modularity.md`](../../docs/architecture/modularity.md).
- Target file length is **< 300 lines**.
- Keep HTTP routing handlers, business domain services, and database repositories separated into clean, cohesive files.

## Local Verification Gates

```bash
cd services/api && go vet ./...
cd services/api && go test ./...
```
