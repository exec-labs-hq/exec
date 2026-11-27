---
name: metrics
description: Add metrics to any Exec code in Go, Rust, TypeScript, or the renderer through the shared catalog and adapters. Use whenever you build or change a feature, endpoint, IPC command, background loop, child process, provider call, or failure path, and whenever you see a hand-built Prometheus collector, a counter in a global variable, or analytics code.
---

# Skill: Exec Metrics

Use this skill for every new feature and every change that can fail, wait, retry, refuse, or cross a process boundary.
The architecture, privacy rules, and limits live in [`docs/architecture/metrics.md`](../../../docs/architecture/metrics.md).
This file is the working checklist.
Logging has its own skill: [`logs`](../logs/SKILL.md).
A log line records one event.
A metric records the aggregate.

## 1. Rules That Never Bend

- Record through the adapter for your language.
  Never create a Prometheus collector, a counter in a global, a metrics file, or an analytics call in feature code.
- Every metric is in `packages/core/src/metrics/catalog.json` first.
  Use the generated name.
  Never type a metric name or a label value as a free string where a generated one exists.
- Desktop metrics have zero open labels: every desktop label lists its closed allowed values in the catalog.
  The only open labels (`open: true`) are API-only (`route` on HTTP metrics and `model` on inference token and cost counters, each `limit: 128`, collapsing overflow into `other`).
  Never put a user id, organization id, session id, path, URL, prompt, command, or error text in a label.
- Never record from a real-time audio callback, an OS callback, or a per-frame loop.
  Bump an atomic there and let a non-real-time thread record it.
- Never block, never throw, never return an error from a record call.
  Instrumentation must not break the feature it measures.
- Record once, where the outcome is known.
  If the caller counts the failure, the callee returns the error and does not count it too.

## 2. Decide If It Deserves A Metric

Add a metric only if you can name the decision or alert it drives.

| Ask | Yes means |
|---|---|
| Would someone page or roll back on it? | A technical signal worth keeping. |
| Would a product decision change with it? | A product signal worth keeping. |
| Does it explain cost or margin? | A business signal. Prefer the Postgres ledger when the data is already there. |
| Is it only "interesting"? | Do not add it. A log line or nothing. |

Do not add a metric because a number is easy to get.
`node scripts/metrics/check-adapters.mjs` fails on a catalog entry that nothing records.

## 3. What To Measure For A New Feature

Cover the failure paths as carefully as the happy path.

| Your code | Add |
|---|---|
| A user-visible action or surface | One counter of uses. Reuse `exec_ui_feature_used_total` by adding real Console surfaces or workspace tab kinds (such as `notifications` and `video_editor`, never internal route states like `profile`, `new_work`, `thread`, or `session`) to its values. |
| A call to something that can fail (API, provider, child process, database) | One counter by `outcome` (`ok` plus each distinct failure class), and one duration histogram. |
| A refusal, limit, or rate limit | One counter by `reason`. |
| A retry, fallback, or degraded mode | One counter by `outcome`, so a rising fallback rate is visible. |
| A queue or pool | API only: a gauge read at scrape time. Desktop: a counter of drops and refusals. |
| A place where data can be lost or destroyed | A counter with an alert. Silent loss is the worst bug. |

Outcome label values are a short, closed list of classes, such as `ok`, `client_error`, `server_error`, `unreachable`.
Never use a raw error code from outside your process as a label value.
Map it to a class.

## 4. The Four Steps

1. **Catalog.**
   Add the entry to `catalog.json`.
   Pick `origin`: `api` if the Go API records it, `desktop` if an install reports it.
   Name it `exec_<area>_<name>_<unit>`.
   Counters end in `_total`.
   Histograms end in `_seconds`, `_bytes`, `_ratio`, or `_rows`.
   Share a value list between metrics with `valueSets` and `valuesRef`.
2. **Generate.**
   Run `node scripts/metrics/generate.mjs`.
   Commit the regenerated files.
   The lint refuses a forbidden label name, too many label combinations, an open label on a desktop metric, and a desktop gauge.
3. **Record.**
   Use the recipe for your language below.
4. **Test.**
   Add a test that proves the record happens on the path you changed, with the labels you expect.
   Prove a failure path as well as a success path.

## 5. Per-Language Recipes

### Go (`services/api`)

```go
m.Inc(metrics.APIInferenceRefusalsTotal, metrics.Labels{"reason": "rate_limited"})
m.Observe(metrics.APIInferenceDurationSeconds, duration.Seconds(), metrics.Labels{"operation": op, "status": status})
m.Add(metrics.APIVoiceSessionsActive, 1, nil)      // gauge up, and -1 when it ends
```

- Packages take an optional `*metrics.Registry`.
  A nil registry records nothing, so there is no guard to write.
- `main.go` builds one registry with `metrics.New(logger)` and passes it down.
- Map a value into a closed label in one small function next to the code, as `providerLabel` does in the inference gateway.
- A gauge that reads live state (a pool, a queue depth) is a scrape-time collector: see `WatchPool`.
- Never import `github.com/prometheus/...` outside `internal/metrics`.
- HTTP request, duration, in-flight, and panic metrics already exist.
  Do not add per-handler ones.

### Rust

```rust
exec_runtime_metrics::inc(exec_runtime_metrics::APP_LAUNCHES_TOTAL, &[]);
exec_runtime_metrics::inc(
    exec_runtime_metrics::APP_USAGE_SYNC_BATCHES_TOTAL,
    &[("outcome", "retired")],
);
exec_runtime_metrics::observe(
    exec_runtime_metrics::APP_CLOUD_REQUEST_DURATION_SECONDS,
    started.elapsed().as_secs_f64(),
    &[("outcome", "ok")],
);
```

- A crate adds `exec-runtime-metrics = { path = ... }` and nothing else.
- Recording does nothing until the app turns it on, so a library crate and its tests need no setup.
- A test that turns recording on takes `crate::metrics::global_test_lock()` first, because the registry is process-wide.
  Assert that your sample is present, not that it is the only one.
- A child binary does not upload.
  It writes complete `.json` spool files with `write_spool` (bounded by file count and byte cap rather than 24h expiry), and the app chunks uploads to `MAX_BATCH_SAMPLES` (`256` samples, ~`48 KiB`) and retains `pending.json` for up to 30 days across restarts.
- Keep an idle app timer-free: `/v1/telemetry/metrics` stays excluded from `APP_CLOUD_REQUEST*` self-recording, and sign-in wakeup fires only on `signed-out -> signed-in`.
  Note the 60s pre-upload crash window on `APP_LAUNCHES_TOTAL` vs. `APP_UNCLEAN_EXITS_TOTAL` and the client-reported histogram bucket-vs-sum bound in `docs/architecture/metrics.md`.

### Node (`packages/core`)

```ts
import { metrics } from '../metrics/index.js';
metrics.inc('exec_agent_unknown_vendor_events_total', { harness: harnessLabel(id) });
metrics.observe('exec_agent_session_operation_duration_seconds', ms / 1000, { harness });
```

- An entrypoint calls `createProcessMetrics('service-name')` once, and `metrics.flush()` on its shutdown path.
  Before that, recording does nothing.
- The label type comes from the catalog, so a wrong value is a compile error.
  When a value comes from an open string, map it to the closed set in one function, as `harnessLabel` does, with `other` as the fallback.
- Hosts never write to stdout.
  Metrics go to a spool file the app reads.

### Renderer (`apps/desktop/ui`)

```ts
import { metrics } from '../../platform/metrics/index.js';
metrics.inc('exec_ui_error_toasts_total', {});
```

- Recording is fire and forget.
  It never waits on the app and never reports its own failure.
- Record from a hook or a handler, once per event.
  A render is not an event.
  Use an effect keyed on the value that changed, as `useFeatureUsageMetric` does.
- Never call `invoke('metric_record')` yourself; `metric_record` is primary-webview-only and restricted to renderer-origin catalog metrics, while Settings consent uses Console-only `metrics_enabled` and `set_metrics_enabled` (`{ enabled, lockedByEnvironment }`, see `docs/contracts/ipc.md`).
- Clerk `user.deleted` soft-deletes `users` (`deleted_at`) and deletes `app_activity` and `app_feature_first_use` in the same webhook transaction (`Record` is a no-op for soft-deleted users, `organization.deleted` sets `organization_id = NULL`, and `ON DELETE CASCADE` remains as a schema backstop).

## 6. Where To Record

- **A user-facing surface:** when it is entered, not on every render.
- **An outbound call:** once, where the response or failure is classified.
- **A settled operation:** where it settles, so the count and the ledger cannot disagree.
- **A refusal:** at the point that refuses.
- **A loop:** once per pass with counts, never per item.

## 7. Verify

- Catalog and boundaries: `node scripts/metrics/generate.mjs --check && node scripts/metrics/check-adapters.mjs && node --test scripts/metrics/metrics.test.mjs` (gate `metrics-contract`).
- Rust adapter: `cargo fmt --all -- --check && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked` in `packages/runtime-metrics` (gate `metrics-rust`).
- Run only the test file you added or changed.
  Run `bash scripts/agents/agent-verify` once before you call the work done.

## 8. Common Mistakes

| Mistake | Fix |
|---|---|
| A label holds an id, a path, or free text | Use a class from a closed list. Put the id in a log line. |
| A new metric with no test | Add a test that proves it is recorded with the right labels. |
| A gauge in a desktop metric | Use a counter or a histogram. Installs cannot be merged into one gauge. |
| Counting in the callee and the caller | Count once, where the outcome is decided. |
| An error code from a vendor as a label value | Map it to a short class. |
| A histogram with no clear unit | Name the unit in the metric name and record in that unit. |
| A metric "for later" | Remove it. The boundary check will fail on it anyway. |
