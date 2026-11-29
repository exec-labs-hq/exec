# Metrics Contract

Every Exec process records metrics through one adapter per language.
No feature code builds a Prometheus collector, opens a metrics file, or calls a metrics endpoint.
Logs record events.
Metrics record aggregates: rates, durations, and counts that answer "is it healthy" and "is it used" without reading a log line.

## One Catalog, Generated Bindings

The catalog is `packages/core/src/metrics/catalog.json` (currently 34 metrics: 17 `api`-origin and 17 `desktop`-origin, plus `maxBatchSamples: 256`).
It lists every metric with its name, type, origin, help text, labels, and histogram buckets.
`node scripts/metrics/generate.mjs` turns it into typed bindings and matching `MaxBatchSamples` / `MAX_BATCH_SAMPLES = 256` constants for each runtime, and `--check` fails if one is stale.

| Runtime | Binding | Call site |
|---|---|---|
| Go API | `services/api/internal/metrics/catalog_gen.go` | `m.Inc(metrics.APIPanicsTotal, nil)` |
| Rust (app, daemon, crates) | `packages/runtime-metrics/src/catalog_gen.rs` | `exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[])` |
| Node (`packages/core`) | `packages/core/src/metrics/catalog.generated.ts` | `metrics.inc('exec_app_ipc_timeouts_total', {})` |
| Renderer | `apps/desktop/ui/platform/metrics/catalog.generated.ts` | `metrics.inc('exec_ui_feature_used_total', { feature: 'canvas' })` |

A record that breaks the catalog is refused and never stored.
An unknown name, a label outside its allowed set, a missing label, a negative counter, or a non-finite value is refused.
The Go adapter counts refusals in `exec_metrics_rejected_total{reason}`.
A non-zero value there means a producer is wrong.

## What Is A Metric Here

A metric earns its place by driving a decision or an alert.
Product, business, and technical metrics all follow the same rule.
There is no "might be useful later": the check `node scripts/metrics/check-adapters.mjs` fails on a catalog entry that no production code records.

Metric names are `exec_<area>_<name>_<unit>`.
Counters end in `_total`.
Histograms end in a unit: `_seconds`, `_bytes`, `_ratio`, or `_rows`.
Origin is `api` for metrics the API records itself and `desktop` for metrics installs report.

## What Is Measured

| Question | Metric |
|---|---|
| Is the API healthy? | `exec_api_http_*`, `exec_api_panics_total`, `exec_api_db_pool_connections` |
| Does inference work, and what does it cost? | `exec_api_inference_*` |
| Does voice work, and how fast does it answer? | `exec_api_voice_*` (sessions, duration, response latency), `exec_voice_failures_total` |
| Do agents work? | `exec_agent_session_operations_total`, `exec_agent_turns_total`, `exec_agent_turn_duration_seconds` |
| Do exports work? | `exec_video_exports_total`, `exec_video_export_duration_seconds` |
| Is the app stable? | `exec_app_launches_total`, `exec_app_unclean_exits_total`, `exec_app_child_restarts_total`, `exec_app_ipc_timeouts_total` |
| Is usage data being lost? | `exec_app_usage_sync_batches_total{outcome="retired"}` |
| Which surfaces are used? | `exec_ui_feature_used_total` (20 Console surfaces and workspace tab kinds, including `notifications` and `video_editor`, excluding internal route states like `profile`, `new_work`, `thread`, and `session`), plus `app_activity` in Postgres for active people and retention |

Not measured on purpose:

- Sign-in outcomes. Desktop metrics are only sent once signed in, so a failed or abandoned sign-in could never be reported. Measure that funnel from the auth provider.
- Audio engine internals and per-frame voice quality. Voice failures and response latency cover what a person feels, and an audio callback must never record.
- Swarm and per-tool counts. Agent turn outcomes cover the signal, and a swarm adds labels without adding a decision.

## Cardinality And Privacy

Labels are closed sets by default.
Desktop metrics have zero open labels: every desktop label lists its allowed values in the catalog, and a desktop metric can use nothing else.
The only open labels (`open: true`) are API-only: `route` on HTTP request and duration metrics (`limit: 128`) and `model` on inference token and cost counters (`limit: 128`).
Each open label is bounded to printable non-space ASCII and collapses further distinct values into `other` past its limit.
A catalog lint enforces the rest:

- At most 4 labels and 1024 label combinations per metric.
- Label names that carry identity or content are forbidden: `user_id`, `organization_id`, `install_id`, `session_id`, `request_id`, `path`, `url`, `error`, `message`, `command`, `prompt`, `email`, and similar.
- A desktop metric is a counter or a histogram, never a gauge, because the API merges many installs into one series and a gauge has no meaningful merge.

Never put a prompt, transcript, file path, command, or error text in a label, a value, or a metric name.
A harness, a feature, or a failure class is a label.
A person is not.

## How A Desktop Metric Reaches Prometheus

```text
renderer --ipc metric_record--+
Node hosts --spool file-------+
Rust app and crates ----------+--> exec-runtime-metrics registry (in memory, deltas)
                              |          |  first record schedules one upload, 60s later
                              |          v
                              |   POST /v1/telemetry/metrics (Clerk auth, deltas only)
                              |          v
                              |   API validates against the same catalog
                              |          +--> fleet series --> GET /metrics --> Prometheus
                              |          +--> Postgres app_activity, app_feature_first_use
```

- Recording updates an in-memory aggregate and never blocks on I/O.
  Renderer records enter through primary-webview-only `metric_record`, which accepts only renderer-origin metrics.
- The first record after an upload wakes the uploader, which waits one minute to batch.
  An idle app runs no timer: `/v1/telemetry/metrics` is excluded from `APP_CLOUD_REQUEST*` self-recording (so uploading a batch does not mark the registry dirty again), and the sign-in wakeup fires only on a `signed-out -> signed-in` transition rather than on background token refreshes.
- Batches are chunked on the client to at most `256` samples (`MAX_BATCH_SAMPLES`, ~`48 KiB` per upload chunk under the `64 KiB` API body limit).
- A Node process writes its deltas as complete `.json` spool files under the metrics directory, and the app reads and removes them on its next upload.
  A file appears under its final name only when fully written, and `.json` spool files are bounded by file count and byte cap rather than a 24-hour expiry (only stale `.tmp` files use age cleanup).
- Nothing is sent while signed out.
  The deltas wait in memory and are sent after sign-in.
- A failed upload puts the deltas back and retries with backoff up to 15 minutes.
  Only a refusal that retrying cannot cure (`invalid_request`) drops a batch.
- On quit, unsent deltas are saved to `pending.json` (retained for up to 30 days across restarts) and sent on the next launch.
- Because the first upload waits 60 seconds, a crash within the first 60 seconds before that upload completes leaves the `running` marker for the next launch (incrementing `exec_app_unclean_exits_total`) without having uploaded that run's `exec_app_launches_total` increment.
- The API merges deltas into fleet-wide series and exposes them with its own metrics on an internal listener.

Delivery is at least once.
A batch whose response was lost can be counted twice.
Metrics are an operations and product signal, not a billing record, and the usage ledger stays the billing authority.

## Consent

Usage data is on by default, with a switch in Settings under Privacy & Data backed by the Console-only shell commands `metrics_enabled` and `set_metrics_enabled` (`{ enabled, lockedByEnvironment }`).
The switch is a marker file `disabled` in the metrics directory, so the choice is honored before anything else starts.
`DO_NOT_TRACK=1` and `EXEC_METRICS=0` turn collection off (`lockedByEnvironment: true`) for the whole process, whatever the file says.
Turning it off discards anything not yet sent, including spool files and the saved pending batch.

Desktop series carry no person.
The API reads the person from the verified session, never from the request body.
They go to Postgres only, in two tables:

| Table | Holds | Used for |
|---|---|---|
| `app_activity` | day, user, install, app version, OS, surfaces used that day | DAU, WAU, MAU, retention |
| `app_feature_first_use` | the first day a person used each surface | activation funnel |

On Clerk `user.deleted`, the webhook transaction soft-deletes the `users` row (`deleted_at`) and deletes the user's `app_activity` and `app_feature_first_use` rows (`Record` is a no-op for soft-deleted users, and `ON DELETE CASCADE` remains as a schema backstop).
Day is the server's UTC day, because a client clock cannot be trusted for a retention curve.
An install is "active" on a day when it reports any metric, so an app that is open and untouched is not counted.

## Where Metrics Live

| Process | Destination |
|---|---|
| API | `GET /metrics` on `EXEC_METRICS_ADDR` (for example `127.0.0.1:9464`), unset by default |
| Rust and Node processes | `~/Library/Application Support/Exec/Metrics/` on macOS, `$XDG_STATE_HOME/exec/metrics/` elsewhere, `EXEC_METRICS_DIR` overrides |

The metrics endpoint is unauthenticated, so it is served on its own listener and never through the public router.
Bind it to a private interface.
Business metrics such as cost per user, spend-limit hits, and unknown-cost share come from the Postgres usage ledger, not from Prometheus.

## API Limits

| Limit | Value |
|---|---|
| Body of one batch | 64 KiB (client chunks target ~48 KiB) |
| Samples in one batch | 256 (`MaxBatchSamples` / `MAX_BATCH_SAMPLES`) |
| Count in one sample | 1,000,000 (`maxIncrement`) |
| Sum in one histogram sample | 1e12 (`maxSum`) |
| Batches per person | 1 per 10 seconds, answered `429` with `Retry-After` |
| Aggregated desktop series | 8,192 |

Histogram sums must fit the occupancy-weighted bucket bounds, as well as `maxSum`. A populated overflow bucket has no finite upper bound beyond `maxSum`. Validation permits floating-point summation roundoff proportional to the observation count times machine epsilon, and conservatively allows equality at open lower bounds. These checks reject impossible aggregates; they cannot verify that a client actually observed the reported values.

Merging is the point of no return: after it the API answers `204` whatever happens to the activity record, so a client never re-sends deltas that were already counted.

## Adding A Metric

Load [`.agents/skills/metrics/SKILL.md`](../../.agents/skills/metrics/SKILL.md).
Edit the catalog, run the generator, record with the generated name, and add a test that proves the record happens.

## Verification

- Contract and boundaries: `node scripts/metrics/generate.mjs --check && node scripts/metrics/check-adapters.mjs && node --test scripts/metrics/metrics.test.mjs` (gate `metrics-contract`)
- Rust adapter: `cargo test` in `packages/runtime-metrics` (gate `metrics-rust`)
- Go: `go test ./internal/metrics ./internal/appactivity ./internal/http/...` in `services/api`
- Node adapter: `npx tsx --test test/metrics.test.ts test/sessionMetrics.test.ts` in `packages/core`
- Renderer: `npx vitest run ui/platform/metrics ui/app/console/lifecycle` in `apps/desktop`
