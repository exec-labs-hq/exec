# Go API Gateway & Services Subsystem

@AGENTS.md

## Claude Code Quick Verification

When working on the Go cloud API:

```bash
cd services/api && go vet ./...
cd services/api && go test ./...
```

## Key Rules for Claude Code
- Verified Clerk JWT subject is the sole authentication authority.
- Admin routes must return 404 (not 403) when org in path mismatches token to prevent org existence leaks.
- Parameterize all SQL queries (`database/sql` / `pgx`).
- Keep files <300 lines; separate HTTP handlers, domain services, and database queries.
