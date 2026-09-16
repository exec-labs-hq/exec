# Go API Gateway & Services Subsystem

@AGENTS.md

## Claude Code Quick Verification

When working on the Go cloud API:

```bash
cd services/api && go vet ./...
cd services/api && go test ./...
```

## Folder Routing & File Creation Guide

- **New Cloud Endpoint / Domain:** `internal/<domain>/` (<250L, separate `handler.go`, `service.go`, `repository.go`).
- **Database Migrations:** `migrations/000014_<feature>.up.sql` and `migrations/000014_<feature>.down.sql`.
- **HTTP Routing / Middleware:** `internal/http/`.

## Key Rules for Claude Code
- Verified Clerk JWT subject is the sole authentication authority.
- Admin routes must return 404 (not 403) when org in path mismatches token to prevent org existence leaks.
- Parameterize all SQL queries (`database/sql` / `pgx`).
- Keep files <300 lines; separate HTTP handlers, domain services, and database queries.
