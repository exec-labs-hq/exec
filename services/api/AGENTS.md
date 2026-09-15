# Go API Gateway & Services Subsystem

Local instructions for agents working within `services/api/`.

## Architecture & Responsibilities

- `services/api/` contains the Go cloud API:
  - Authentication token verification via Clerk SDK.
  - Organization read models, membership, and invitations.
  - Usage ingestion, billing synchronization, and telemetry.
  - Inference gateway routing for cloud-hosted models.

## Security & Authorization Rules

- **Authentication:** Verified Clerk session claim (`sub`) is the sole identity authority.
- **Client Input:** Never trust client-supplied user IDs, roles, or organization IDs.
- **Administration Routes:** Require signed `org_id` in JWT to match path parameter. Return `404` (not `403`) on mismatch to avoid leaking organization existence.
- **Last Admin Invariant:** The last administrator of an organization cannot be deleted or demoted. The critical section (check, Clerk mutation, Postgres write) must be locked atomically.
- Parameterize all SQL queries (`database/sql` or `pgx`). See `.agent/rules/security.md`.

## Modularity & File Size

- Strictly adhere to `.agent/rules/modularity.md`.
- Target file length is **< 300 lines**.
- Keep HTTP routing handlers, business domain services, and database repositories separated into clean, cohesive files.

## Local Verification Gates

```bash
cd services/api && go vet ./...
cd services/api && go test ./...
```
