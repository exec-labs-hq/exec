# Interface Contract: Cloud API Gateway

Interface contracts governing HTTP & WebSocket endpoints exposed by `services/api` (Go API Gateway).

## Endpoints Summary

- `POST /api/v1/auth/session`: Exchange Clerk token for session credentials.
- `GET /api/v1/organizations`: List organizations and user role memberships.
- `GET /api/v1/usage/summary`: Aggregate token and compute usage metrics.
- `POST /api/v1/harness/relay`: Cloud fallback harness event relay.

## Inference Gateway

Served by `internal/inference` through `internal/http/handlers/inference*.go`.
Every route requires a valid Clerk bearer token and nothing else.
An active organization in the token is recorded on usage as a billing label, never required.
The provider key stays on the server.

| Route | Body | Budget |
|---|---|---|
| `POST /v1/inference/decisions` | `{model, state, questions}` | 15s finite request |
| `POST /v1/inference/chat` | `{model, fallbacks?, messages, max_tokens?, temperature?, top_p?, stop?, response_format?, stream?}` | 2 min, or SSE with 2 min idle and 10 min max |
| `GET /v1/inference/models` | none | 15s finite request |

- `model` is an alias (`fast`, `smart`, `decide`) or a reference `<provider>:<model>` such as `openrouter:anthropic/claude-sonnet-4.5`.
- A reference without a prefix uses the default provider.
- Only aliases and allowlisted references reach a provider; anything else is `400 model_not_allowed`.
- `fallbacks` must use the same provider as `model`.
- Decision questions are `choice` (criteria object of 2-32 labels), `noul` (optional `{true, false}` criteria), or `score` (criteria array of 2-10 levels), at most 16 per request.
- `GET /v1/inference/models` returns `{models: [...], aliases: {...}}`.
- A streamed chat sends `event: chunk` events and ends with exactly one `event: done` or `event: error`.
- A stream whose client stops reading for 30s is ended.
- `max_tokens` is capped at `EXEC_INFERENCE_MAX_OUTPUT_TOKENS` (default 8192) and sent at that cap when omitted.
- A model ID is 1-200 characters of `A-Z a-z 0-9 . _ ~ : / @ + -`.
- Paid calls are sent to the provider exactly once and never retried by the server: a resend could be a second charge. Retry on `retryable: true`; each attempt is its own metered call.
- `POST /v1/inference/decisions` accepts an optional `Idempotency-Key` header (16-128 characters of `A-Z a-z 0-9 _ - . :`). With it, the decision is bought at most once per user and key:
  - The first attempt buys the decision and records its answer durably (`inference_idempotency`, 24 hours). A retry with the same key and the same request returns that answer with `Idempotent-Replayed: true`, writes no ledger row, and does not call the provider.
  - Keys are scoped to the signed-in user. The same key from another user is a different key.
  - A keyed call keeps running after the caller's deadline or connection is gone (bounded at 60s), so the answer exists when the caller retries.
  - A retry that arrives while the first attempt is still running gets `409 idempotency_in_progress` (`retryable: true`). The same key with a different request gets `422 idempotency_key_reuse` (`retryable: false`).
  - An attempt refused before the provider did any work (invalid request, quota, ledger unavailable, or an explicit provider refusal such as 401, 402, 403, 404, 413, 429) released the key, so a retry buys: nothing was bought.
  - An attempt that may have been bought keeps the key: a provider timeout, a lost connection, an unusable answer, any provider 5xx (including 503 and 529) or 504, an unrecognized failure, or a server that died before recording the answer (its claim reads as unknown after 2 minutes). A retry gets `409 idempotency_outcome_unknown` (`retryable: false`) and the gateway sends no second paid request. The original attempt's late answer, if it arrives, still completes the record and is replayed. The hold lasts until the record expires (24 hours); a caller that accepts the risk of paying again sends a new key.
  - If the idempotency record cannot be read, the call is refused with `503 inference_unavailable` before any purchase.
  - The desktop derives the key from the exact request content, so a retry after a local timeout, a lost response, or an app restart reuses it with no local state.
- `usage` in responses is `{meters: [{meter, unit, quantity, cost_usd?}], cost_usd?}`, for example `{"meters": [{"meter": "input_tokens", "unit": "token", "quantity": 276}], "cost_usd": "0.000011592"}`.
- Money is an exact decimal string in USD, never a float.
- Meters are independent measurements, not addends: `reasoning_tokens` is part of `output_tokens`, and total tokens are `input_tokens + output_tokens`.

Metering is stored in two tables.
`inference_requests` has one row per provider call: owner, capability, provider and its request ID, models, status, the billed total `cost_usd`, `cost_state`, and the provider's usage report.
`inference_usage` has zero or more meter lines per call: `(meter, unit, quantity, cost_usd?)`, so a new kind of usage needs no schema change.
The request row is written as `pending` before the provider is called and settled with its meter lines in one transaction as `ok`, `error`, or `canceled`.
If the row cannot be written, the call is refused with `503 inference_unavailable` and the provider is never called.
`cost_state` is `reported` (the provider's figure), `none` (refused by the provider before running: zero, and no meter lines), or `unknown` (`cost_usd` is NULL: a charge may exist but its amount is unknown, including every realtime voice row, whose cost the desktop cannot see).
Money columns are `numeric(24,12)`; provider amounts are rounded to those twelve decimals once, at the adapter, which removes float noise and nothing the provider reported.
Settling is total: a malformed optional detail (an unparseable cost, a bad meter line, an oversized ID or report) is dropped and logged, and the call still settles.
Only a database that cannot be reached, after one retry, leaves a row `pending`.
A row still `pending` 16 minutes after it started (calls are capped at 15) was orphaned by a crash; the user's next call settles it as `error` with `error_code` `abandoned` and an unknown cost.
On shutdown, calls in flight are stopped after a 3s grace and settle as `canceled`.

Each user is limited on the server key, enforced atomically with writing the pending row, so the limits hold across every API instance.
Zero disables a limit.

| Limit | Default | Refusal |
|---|---|---|
| calls in flight (`EXEC_INFERENCE_MAX_CONCURRENT_PER_USER`) | 4 | `429 rate_limited`, retryable, `Retry-After: 5` |
| calls started per rolling minute (`EXEC_INFERENCE_MAX_REQUESTS_PER_MINUTE`) | 30 | `429 rate_limited`, retryable, `Retry-After` until a slot frees |
| reported spend per rolling 24 hours (`EXEC_INFERENCE_DAILY_BUDGET_USD`) | 5 | `429 usage_limit_reached`, not retryable |

The budget counts reported costs.
A call whose cost is unknown is not priced (that would be inventing a number); its exposure is bounded instead by the other three limits.

Errors use the standard `{error: {code, message, request_id, retryable, action?}}` body with fixed copy.
Provider text never reaches the client.
A provider backoff hint is forwarded as `Retry-After` on retryable failures.

| Provider condition | Status | `code` | Retryable |
|---|---|---|---|
| invalid request (our validation, provider 400/422) | 400 | `invalid_request` | no |
| model not allowed or provider not configured | 400 | `model_not_allowed` | no |
| provider lacks the operation | 400 | `not_supported` | no |
| too large (413) | 413 | `request_too_large` | no |
| rate limited (provider 429, or a per-user limit) | 429 | `rate_limited` | yes |
| user's spend budget reached | 429 | `usage_limit_reached` | no |
| timeout (408, 504, 524, deadline) | 504 | `inference_timeout` | yes |
| content declined (403) | 502 | `inference_declined` | no |
| server credentials (401), model gone (404), other 4xx | 502 | `inference_unavailable` | no |
| out of credits (402) | 503 | `inference_unavailable` | no |
| overloaded (503, 529), or stopped by a server shutdown | 503 | `inference_unavailable` | yes |
| provider failure (5xx), network, unusable response | 502 | `inference_unavailable` | yes |

A provider 401 or 403 concerns Exec's server credentials, so it is never returned as 401 or 403, which would sign the user out.

## Contract Integrity
API contracts are versioned. Any breaking change must increment version (`v1` $\to$ `v2`) or maintain backward compatibility.
Run verification:
```bash
cd services/api && go vet ./... && go test ./...
```
