# Interface Contract: Cloud API Gateway

Interface contracts governing HTTP & WebSocket endpoints exposed by `services/api` (Go API Gateway).

## Endpoints Summary

- `POST /api/v1/auth/session`: Exchange Clerk token for session credentials.
- `GET /api/v1/organizations`: List organizations and user role memberships.
- `GET /api/v1/usage/summary`: Aggregate token and compute usage metrics.
- `POST /api/v1/harness/relay`: Cloud fallback harness event relay.

## Contract Integrity
API contracts are versioned. Any breaking change must increment version (`v1` $\to$ `v2`) or maintain backward compatibility.
Run verification:
```bash
cd services/api && go vet ./... && go test ./...
```
