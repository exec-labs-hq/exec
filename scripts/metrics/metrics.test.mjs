import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadCatalog, validateCatalog } from './catalog.mjs';
import { boundaryViolations, unrecordedMetrics } from './check-adapters.mjs';
import { goIdent, renderGo, renderRust, renderTs } from './render.mjs';

const REAL = new URL('../../packages/core/src/metrics/catalog.json', import.meta.url).pathname;

const metric = (overrides = {}) => ({
  name: 'exec_app_things_total', type: 'counter', origin: 'desktop', help: 'Things.', labels: [], ...overrides,
});
const catalogWith = (...metrics) => ({ version: 1, valueSets: {}, metrics });
const rejects = (raw, pattern) => assert.throws(() => validateCatalog(raw), pattern);

test('the real catalog is valid', () => {
  assert.ok(loadCatalog(REAL).metrics.length > 0);
});

test('names follow the convention', () => {
  validateCatalog(catalogWith(metric()));
  rejects(catalogWith(metric({ name: 'things_total' })), /name must match/u);
  rejects(catalogWith(metric({ name: 'exec_Things_total' })), /name must match/u);
  rejects(catalogWith(metric(), metric()), /duplicate name/u);
  rejects(catalogWith(metric({ name: 'exec_app_things' })), /counters end in _total/u);
  rejects(catalogWith(metric({ name: 'exec_app_total' })), /area and metric before _total/u);
  rejects(catalogWith(metric({ type: 'histogram', name: 'exec_app_things_total', buckets: [1] })), /only counters end in _total|histograms end in a unit/u);
  rejects(catalogWith(metric({ type: 'histogram', name: 'exec_app_wait', buckets: [1] })), /histograms end in a unit/u);
  rejects(catalogWith(metric({ type: 'histogram', name: 'exec_app_seconds', buckets: [1] })), /area and metric before _seconds/u);
});

test('identity, content, and free-text label names are forbidden', () => {
  for (const name of ['user_id', 'organization_id', 'install_id', 'path', 'url', 'error', 'message', 'prompt', 'email', 'session_id', 'le']) {
    rejects(catalogWith(metric({ labels: [{ name, values: ['a'] }] })), /forbidden/u);
  }
});

test('labels are closed sets, and open ones are API-only and bounded', () => {
  rejects(catalogWith(metric({ labels: [{ name: 'kind', open: true }] })), /cannot be open on a desktop metric/u);
  validateCatalog(catalogWith(metric({ origin: 'api', labels: [{ name: 'route', open: true, limit: 128 }] })));
  rejects(catalogWith(metric({ origin: 'api', labels: [{ name: 'route', open: true, limit: 9999 }] })), /limit must be/u);
  rejects(catalogWith(metric({ labels: [{ name: 'kind', values: ['a'], limit: 3 }] })), /limit only applies to open/u);
  rejects(catalogWith(metric({ labels: [{ name: 'kind' }] })), /exactly one of/u);
  rejects(catalogWith(metric({ labels: [{ name: 'kind', values: ['Has Space'] }] })), /must match/u);
  rejects(catalogWith(metric({ labels: [{ name: 'kind', values: ['a', 'a'] }] })), /duplicate values/u);
  rejects(catalogWith(metric({ labels: [{ name: 'kind', valuesRef: 'missing' }] })), /unknown value set/u);
});

test('cardinality is bounded per metric', () => {
  const values = (n) => Array.from({ length: n }, (_, i) => `v${i}`);
  rejects(catalogWith(metric({ labels: [{ name: 'a', values: values(40) }, { name: 'b', values: values(40) }] })), /exceeds/u);
  rejects(catalogWith(metric({ labels: ['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, values: ['x'] })) })), /at most 4 labels/u);
});

test('a desktop gauge is refused because installs cannot be merged into one', () => {
  rejects(catalogWith(metric({ type: 'gauge', name: 'exec_app_depth' })), /desktop metrics are counters or histograms/u);
  validateCatalog(catalogWith(metric({ type: 'gauge', name: 'exec_api_depth', origin: 'api' })));
});

test('histograms need strictly increasing positive buckets and only histograms have them', () => {
  const histogram = (buckets) => metric({ type: 'histogram', name: 'exec_app_wait_seconds', buckets });
  validateCatalog(catalogWith(histogram([0.1, 1])));
  rejects(catalogWith(histogram([])), /buckets required/u);
  rejects(catalogWith(histogram([1, 1])), /strictly increase/u);
  rejects(catalogWith(histogram([-1, 1])), /positive number/u);
  rejects(catalogWith(metric({ buckets: [1] })), /only histograms have buckets/u);
});

test('help is a sentence, and every problem is reported in one pass', () => {
  assert.throws(() => validateCatalog(catalogWith(metric({ help: 'no period' }), metric({ name: 'bad' }))), (error) =>
    /sentence ending/u.test(error.message) && /name must match/u.test(error.message));
});

test('generated bindings are deterministic and desktop-only where only the desktop records', () => {
  const catalog = loadCatalog(REAL);
  for (const render of [renderGo, renderRust, renderTs]) assert.equal(render(catalog), render(catalog));
  const apiOnly = catalog.metrics.find((m) => m.origin === 'api').name;
  assert.ok(renderGo(catalog).includes(`"${apiOnly}"`));
  assert.ok(!renderRust(catalog).includes(apiOnly));
  assert.ok(!renderTs(catalog).includes(apiOnly));
  assert.match(renderRust(catalog), /buckets: &\[[0-9.]+(, [0-9.]+)*\]/u, 'Rust float literals need a decimal point');
});

test('Go, Rust, and TypeScript bindings emit matching maxBatchSamples constants', () => {
  for (const catalog of [loadCatalog(REAL), validateCatalog({ ...catalogWith(metric()), maxBatchSamples: 512 })]) {
    const goLimit = Number(renderGo(catalog).match(/^const MaxBatchSamples = (\d+)$/mu)?.[1]);
    const rustLimit = Number(renderRust(catalog).match(/^pub const MAX_BATCH_SAMPLES: usize = (\d+);$/mu)?.[1]);
    const tsLimit = Number(renderTs(catalog).match(/^export const MAX_BATCH_SAMPLES = (\d+);$/mu)?.[1]);
    assert.equal(goLimit, catalog.maxBatchSamples);
    assert.equal(rustLimit, catalog.maxBatchSamples);
    assert.equal(tsLimit, catalog.maxBatchSamples);
  }
});

test('Go identifiers keep acronyms upper-case', () => {
  assert.equal(goIdent('exec_api_http_requests_total'), 'APIHTTPRequestsTotal');
  assert.equal(goIdent('exec_app_ipc_timeouts_total'), 'AppIPCTimeoutsTotal');
  assert.equal(goIdent('exec_api_inference_cost_usd_total'), 'APIInferenceCostUSDTotal');
});

test('only an adapter may import Prometheus or call the native metric command', () => {
  const files = {
    'services/api/internal/inference/gateway.go': 'import "github.com/prometheus/client_golang/prometheus"',
    'services/api/internal/metrics/metrics.go': 'import "github.com/prometheus/client_golang/prometheus"',
    'apps/desktop/ui/features/x/y.ts': "invoke('metric_record', {})",
    'apps/desktop/ui/platform/metrics/index.ts': "invoke('metric_record', {})",
    'apps/desktop/ui/features/x/z.ts': "import type { MetricLabels } from '../../platform/metrics/catalog.generated.js';",
    'apps/desktop/ui/features/x/backtick.ts': 'invoke(`metric_record`, {})',
    'apps/desktop/ui/features/x/url_and_call.ts': 'const docs = "https://example.com"; invoke("metric_record", {});',
    'apps/desktop/ui/features/x/commented.ts': "// invoke('metric_record', {})\n/* invoke(`metric_record`, {}) */",
    'services/api/internal/inference/commented.go': '// import "github.com/prometheus/client_golang/prometheus"\n/* github.com/prometheus/client_golang */',
    'apps/desktop/ui/features/x/y.test.ts': "invoke('metric_record', {})",
  };
  const violations = boundaryViolations(Object.keys(files), (file) => files[file]);
  assert.deepEqual(violations.map((v) => v.split(':')[0]).sort(), [
    'apps/desktop/ui/features/x/backtick.ts',
    'apps/desktop/ui/features/x/url_and_call.ts',
    'apps/desktop/ui/features/x/y.ts',
    'apps/desktop/ui/features/x/z.ts',
    'services/api/internal/inference/gateway.go',
  ]);
});

test('a metric recorded nowhere is reported, whichever language records it', () => {
  const catalog = catalogWith(
    metric({ name: 'exec_app_go_total', origin: 'api' }), metric({ name: 'exec_app_rust_total' }),
    metric({ name: 'exec_app_ts_total' }), metric({ name: 'exec_app_dead_total' }),
  );
  const files = {
    'services/api/internal/x.go': 'm.Inc(metrics.AppGoTotal, nil)',
    'apps/desktop/src-tauri/src/x.rs': 'exec_runtime_metrics::inc(exec_runtime_metrics::APP_RUST_TOTAL, &[])',
    'packages/core/src/x.ts': "metrics.inc('exec_app_ts_total', {})",
    'packages/core/test/x.test.ts': "metrics.inc('exec_app_dead_total', {})",
    'services/api/internal/metrics/catalog_gen.go': 'const AppDeadTotal Name = "exec_app_dead_total"',
  };
  assert.deepEqual(unrecordedMetrics(catalog, Object.keys(files), (file) => files[file]), ['exec_app_dead_total']);
});

test('commented-out calls, consumer comparisons, and adapter plumbing do not count as metric producers', () => {
  const catalog = catalogWith(
    metric({ name: 'exec_ui_feature_used_total' }),
    metric({ name: 'exec_app_commented_total' }),
    metric({ name: 'exec_app_plumbing_total' }),
    metric({ name: 'exec_api_metrics_ingest_batches_total', origin: 'api' }),
    metric({ name: 'exec_api_http_requests_total', origin: 'api' }),
    metric({ name: 'exec_api_db_pool_connections', type: 'gauge', origin: 'api' }),
    metric({ name: 'exec_metrics_rejected_total', origin: 'api' }),
  );
  const files = {
    'services/api/internal/http/handlers/metrics_ingest.go': [
      'h.Metrics.Inc(metrics.APIMetricsIngestBatchesTotal, metrics.Labels{"result": "accepted"})',
      'if sample.Name != string(metrics.UIFeatureUsedTotal) { return nil }',
    ].join('\n'),
    'packages/core/src/x.ts': [
      "// metrics.inc('exec_app_commented_total', {})",
      "/* metrics.inc('exec_app_commented_total', {}) */",
      "METRIC_DEFINITIONS.find((d) => d.name === 'exec_app_plumbing_total')",
    ].join('\n'),
    'apps/desktop/src-tauri/src/x.rs': '#[cfg(test)]\nmod tests {\n  fn t() { exec_runtime_metrics::inc(exec_runtime_metrics::APP_COMMENTED_TOTAL, &[]); }\n}',
    'packages/runtime-metrics/src/lib.rs': 'exec_runtime_metrics::inc(exec_runtime_metrics::APP_PLUMBING_TOTAL, &[])',
    'packages/core/src/metrics/index.ts': "metrics.inc('exec_app_plumbing_total', {})",
    'apps/desktop/ui/platform/metrics/index.ts': "metrics.inc('exec_app_plumbing_total', {})",
    'services/api/internal/metrics/http.go': 'r.Inc(APIHTTPRequestsTotal, Labels{"route": route, "status_class": "2xx"})',
    'services/api/internal/metrics/pool.go': 'prometheus.NewDesc(string(APIDBPoolConnections), "Help.", []string{"state"}, nil)',
    'services/api/internal/metrics/metrics.go': 'if e := r.byName[MetricsRejectedTotal]; e != nil { e.counter.WithLabelValues("unknown_metric").Inc() }',
  };
  assert.deepEqual(unrecordedMetrics(catalog, Object.keys(files), (file) => files[file]), [
    'exec_ui_feature_used_total',
    'exec_app_commented_total',
    'exec_app_plumbing_total',
  ]);
});


test('Rust feature code cannot import or construct Prometheus collectors', () => {
  const files = {
    'apps/desktop/src-tauri/src/feature/prometheus.rs': 'use prometheus::{IntCounter, Registry};',
    'apps/desktop/src-tauri/src/feature/absolute.rs': 'use ::prometheus::Registry;',
    'apps/desktop/src-tauri/src/feature/reexport.rs': 'pub use prometheus_client::metrics::counter::Counter;',
    'apps/desktop/src-tauri/src/feature/multiline.rs': 'use prometheus_client\n  ::registry::Registry;',
    'apps/desktop/src-tauri/src/feature/direct.rs': 'let count = prometheus::IntCounter::new("custom", "Custom.");',
    'apps/desktop/src-tauri/src/feature/extern.rs': 'extern crate prometheus as custom_metrics;',
  };
  const violations = boundaryViolations(Object.keys(files), (file) => files[file]);
  assert.deepEqual(violations.map((v) => v.split(':')[0]).sort(), Object.keys(files).sort());
});

test('Rust feature code cannot bypass the adapter through the metrics facade', () => {
  const files = {
    'apps/desktop/src-tauri/src/feature/counter.rs': 'metrics::counter!("custom").increment(1);',
    'apps/desktop/src-tauri/src/feature/absolute.rs': '::metrics::counter!("custom").increment(1);',
    'apps/desktop/src-tauri/src/feature/histogram.rs': 'metrics :: histogram!("custom").record(1.0);',
    'apps/desktop/src-tauri/src/feature/gauge.rs': 'metrics::gauge!("custom").set(1.0);',
    'apps/desktop/src-tauri/src/feature/import.rs': 'use metrics::{counter, histogram, gauge};',
    'apps/desktop/src-tauri/src/feature/reexport.rs': 'pub use metrics::counter as custom_counter;',
    'apps/desktop/src-tauri/src/feature/extern.rs': 'extern crate metrics as custom_metrics;',
  };
  const violations = boundaryViolations(Object.keys(files), (file) => files[file]);
  assert.deepEqual(violations.map((v) => v.split(':')[0]).sort(), Object.keys(files).sort());
});

test('Rust adapter calls, internals, comments, and test fixtures remain allowed', () => {
  const files = {
    'apps/desktop/src-tauri/src/feature/record.rs': [
      'use exec_runtime_metrics::{inc, APP_LAUNCHES_TOTAL};',
      'inc(APP_LAUNCHES_TOTAL, &[]);',
      'exec_runtime_metrics::observe(exec_runtime_metrics::APP_CLOUD_REQUEST_DURATION_SECONDS, 1.0, &[]);',
      'crate::metrics::run::start();',
      '// use prometheus::Registry;',
      '/* metrics::counter!("custom"); */',
      '#[cfg(test)] mod tests { fn fixture() { metrics::gauge!("custom"); } }',
    ].join('\n'),
    'packages/runtime-metrics/src/registry.rs': 'use prometheus::Registry; metrics::counter!("custom");',
    'apps/desktop/src-tauri/src/feature/tests.rs': 'use prometheus_client::registry::Registry;',
  };
  assert.deepEqual(boundaryViolations(Object.keys(files), (file) => files[file]), []);
});


test('Rust main may call its local metrics module', () => {
  const file = 'apps/desktop/src-tauri/src/main.rs';
  const source = 'mod metrics;\nfn restart() { metrics::child_restarted(metrics::Child::VoiceInput); }';
  assert.deepEqual(boundaryViolations([file], () => source), []);
});
