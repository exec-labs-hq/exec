/**
 * Loads and validates the metric catalog, the single source of truth for every
 * metric Exec records. Producers (Go, Rust, Node, renderer) get typed bindings
 * generated from it, so a call site cannot invent a name, a label, or a value.
 *
 * The lint below is the cardinality and privacy gate: it is what keeps a new
 * metric from becoming a per-user, per-path, or free-text series.
 */

import { readFileSync } from 'node:fs';

const NAME = /^exec_[a-z][a-z0-9]*(_[a-z0-9]+)+$/u;
const LABEL_NAME = /^[a-z][a-z_]*$/u;
const LABEL_VALUE = /^[a-z0-9_]+$/u;
const HISTOGRAM_UNITS = ['_seconds', '_bytes', '_ratio', '_rows'];

/** Identity, content, and free-text names that must never become a label. */
const FORBIDDEN_LABELS = new Set([
  'user_id', 'user', 'org_id', 'organization_id', 'install_id', 'session_id', 'request_id', 'trace_id',
  'id', 'path', 'url', 'error', 'message', 'command', 'file', 'filename', 'name', 'prompt', 'email', 'le', 'quantile',
]);

export const MAX_LABELS = 4;
export const MAX_BUCKETS = 16;
/** Worst-case label combinations for one metric. An open label counts as its limit. */
export const MAX_SERIES = 1024;
/** Distinct values an open label may take before further values collapse into `other`. */
export const DEFAULT_OPEN_LIMIT = 32;
export const MAX_OPEN_LIMIT = 256;
export const DEFAULT_MAX_BATCH_SAMPLES = 256;

/** Reads the catalog file and returns it validated and normalized. */
export function loadCatalog(path) {
  return validateCatalog(JSON.parse(readFileSync(path, 'utf8')));
}

/** Throws one Error listing every problem, so a bad edit is fixed in one pass. */
export function validateCatalog(raw) {
  const problems = [];
  const fail = (message) => problems.push(message);
  if (raw?.version !== 1) fail('version must be 1');
  const maxBatchSamples = raw?.maxBatchSamples ?? DEFAULT_MAX_BATCH_SAMPLES;
  if (!Number.isInteger(maxBatchSamples) || maxBatchSamples < 1 || maxBatchSamples > 4096) {
    fail('maxBatchSamples must be an integer from 1 to 4096');
  }
  const sets = raw?.valueSets ?? {};
  for (const [setName, values] of Object.entries(sets)) checkValues(`valueSets.${setName}`, values, fail);
  const seen = new Set();
  const metrics = (raw?.metrics ?? []).map((metric) => normalize(metric, sets, seen, fail));
  if (metrics.length === 0) fail('catalog has no metrics');
  if (problems.length > 0) throw new Error(`Invalid metric catalog:\n- ${problems.join('\n- ')}`);
  return { version: 1, maxBatchSamples, metrics };
}

function checkValues(where, values, fail) {
  if (!Array.isArray(values) || values.length === 0) return fail(`${where} needs at least one value`);
  if (new Set(values).size !== values.length) fail(`${where} has duplicate values`);
  for (const value of values) {
    if (typeof value !== 'string' || !LABEL_VALUE.test(value)) fail(`${where} value ${JSON.stringify(value)} must match ${LABEL_VALUE}`);
  }
}

function normalize(metric, sets, seen, fail) {
  const name = metric?.name;
  const at = `metric ${name}`;
  if (typeof name !== 'string' || !NAME.test(name)) fail(`${at}: name must match ${NAME}`);
  if (seen.has(name)) fail(`${at}: duplicate name`);
  seen.add(name);
  if (!['counter', 'gauge', 'histogram'].includes(metric.type)) fail(`${at}: type must be counter, gauge, or histogram`);
  if (!['api', 'desktop'].includes(metric.origin)) fail(`${at}: origin must be api or desktop`);
  if (typeof metric.help !== 'string' || !metric.help.endsWith('.')) fail(`${at}: help must be a sentence ending in a period`);
  if (metric.type === 'counter') {
    if (!name?.endsWith('_total')) fail(`${at}: counters end in _total`);
    else if (!NAME.test(name.slice(0, -'_total'.length))) fail(`${at}: name needs area and metric before _total`);
  }
  if (metric.type !== 'counter' && name?.endsWith('_total')) fail(`${at}: only counters end in _total`);
  if (metric.type === 'histogram') {
    const unit = HISTOGRAM_UNITS.find((suffix) => name?.endsWith(suffix));
    if (!unit) fail(`${at}: histograms end in a unit (${HISTOGRAM_UNITS.join(', ')})`);
    else if (!NAME.test(name.slice(0, -unit.length))) fail(`${at}: name needs area and metric before ${unit}`);
  }
  // Desktop series from many installs are merged by the API: a gauge has no meaningful merge.
  if (metric.origin === 'desktop' && metric.type === 'gauge') fail(`${at}: desktop metrics are counters or histograms`);

  const labels = (metric.labels ?? []).map((label) => normalizeLabel(at, label, sets, metric.origin, fail));
  if (labels.length > MAX_LABELS) fail(`${at}: at most ${MAX_LABELS} labels`);
  if (new Set(labels.map((label) => label.name)).size !== labels.length) fail(`${at}: duplicate label names`);
  const series = labels.reduce((total, label) => total * (label.open ? label.limit : label.values.length), 1);
  if (series > MAX_SERIES) fail(`${at}: up to ${series} series exceeds ${MAX_SERIES}`);

  const buckets = metric.buckets ?? [];
  if (metric.type === 'histogram') checkBuckets(at, buckets, fail);
  else if (buckets.length > 0) fail(`${at}: only histograms have buckets`);
  return { name, type: metric.type, origin: metric.origin, help: metric.help, labels, buckets };
}

function normalizeLabel(at, label, sets, origin, fail) {
  const name = label?.name;
  if (typeof name !== 'string' || !LABEL_NAME.test(name)) fail(`${at}: label name ${JSON.stringify(name)} must match ${LABEL_NAME}`);
  if (FORBIDDEN_LABELS.has(name)) fail(`${at}: label ${name} is forbidden (identity, content, or free text)`);
  const forms = ['values', 'valuesRef', 'open'].filter((key) => label?.[key] !== undefined);
  if (forms.length !== 1) {
    fail(`${at}: label ${name} needs exactly one of values, valuesRef, open`);
    return { name, open: false, limit: 0, values: [] };
  }
  if (label.open === true) {
    if (origin === 'desktop') fail(`${at}: label ${name} cannot be open on a desktop metric`);
    const limit = label.limit ?? DEFAULT_OPEN_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_OPEN_LIMIT) fail(`${at}: label ${name} limit must be 1 to ${MAX_OPEN_LIMIT}`);
    return { name, open: true, limit, values: [] };
  }
  if (label.open !== undefined) fail(`${at}: label ${name} open must be true`);
  if (label.limit !== undefined) fail(`${at}: label ${name} limit only applies to open labels`);
  let values = label.values;
  if (label.valuesRef !== undefined) {
    values = sets[label.valuesRef];
    if (values === undefined) fail(`${at}: label ${name} references unknown value set ${label.valuesRef}`);
  } else {
    checkValues(`${at} label ${name}`, values, fail);
  }
  return { name, open: false, limit: 0, values: values ?? [] };
}

function checkBuckets(at, buckets, fail) {
  if (buckets.length === 0 || buckets.length > MAX_BUCKETS) return fail(`${at}: 1 to ${MAX_BUCKETS} buckets required`);
  buckets.forEach((bound, index) => {
    if (!Number.isFinite(bound) || bound <= 0) fail(`${at}: bucket ${bound} must be a positive number`);
    if (index > 0 && bound <= buckets[index - 1]) fail(`${at}: buckets must strictly increase`);
  });
}
