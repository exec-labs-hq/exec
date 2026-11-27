// Package metrics is the one metrics adapter for the Exec API.
//
// Call sites name a metric with a generated constant and pass closed label
// values; they never build a Prometheus collector. The catalog
// (packages/core/src/metrics/catalog.json) is the single source of truth, and
// this package refuses any record that breaks it: an unknown metric, a label
// outside the allowed set, a non-finite value. A refusal is counted in
// exec_metrics_rejected_total so a wrong producer shows up on a dashboard
// instead of silently inventing a series.
//
// A nil *Registry is valid and records nothing, so code under test and
// deployments without metrics need no guards.
package metrics

import (
	"log/slog"
	"math"
	"regexp"
	"sync"
	"sync/atomic"

	"github.com/prometheus/client_golang/prometheus"
)

// Name identifies one catalog metric. Use the generated constants.
type Name string

// Kind is the Prometheus type of a metric.
type Kind string

const (
	Counter   Kind = "counter"
	Gauge     Kind = "gauge"
	Histogram Kind = "histogram"
)

// Origin says which process records a metric. API metrics are recorded here;
// desktop metrics arrive in batches through Ingest.
type Origin string

const (
	OriginAPI     Origin = "api"
	OriginDesktop Origin = "desktop"
)

// Label is one dimension. A closed label accepts only Values; an open label
// accepts printable ASCII but at most Limit distinct values, after which new
// values are recorded as overflowValue so a producer cannot grow the series set.
type Label struct {
	Name   string
	Open   bool
	Limit  int
	Values []string
}

// Definition is one catalog entry.
type Definition struct {
	Name    Name
	Kind    Kind
	Origin  Origin
	Help    string
	Labels  []Label
	Buckets []float64
}

// Labels are the label values for one record, keyed by label name.
type Labels map[string]string

const overflowValue = "other"
const maxWarned = 256

// scrapeTime lists API metrics that a collector reads from live state when
// Prometheus scrapes, so they have no recording path.
var scrapeTime = map[Name]bool{APIDBPoolConnections: true}

// openValue bounds what an open label may contain: printable ASCII, no spaces.
var openValue = regexp.MustCompile(`^[\x21-\x7e]{1,200}$`)

// rejectReason is a value of exec_metrics_rejected_total{reason}.
type rejectReason string

const (
	rejectUnknownMetric  rejectReason = "unknown_metric"
	rejectInvalidLabels  rejectReason = "invalid_labels"
	rejectInvalidValue   rejectReason = "invalid_value"
	rejectBucketMismatch rejectReason = "bucket_mismatch"
	rejectSeriesLimit    rejectReason = "series_limit"
	rejectBatchInvalid   rejectReason = "batch_invalid"
)

// Registry records API metrics and aggregates desktop batches. Safe for concurrent use.
type Registry struct {
	prom   *prometheus.Registry
	logger *slog.Logger
	byName map[Name]*entry
	fleet  *fleet

	warned      sync.Map     // name+reason pairs already logged for server-side calls
	warnedCount atomic.Int32 // bounds entries stored in warned at maxWarned
}

// entry is one API-origin metric with its Prometheus collector.
type entry struct {
	def       Definition
	counter   *prometheus.CounterVec
	gauge     *prometheus.GaugeVec
	histogram *prometheus.HistogramVec
	allowed   []map[string]struct{} // per label: closed value set, nil for open labels

	mu   sync.Mutex
	open []map[string]struct{} // per label: distinct open values seen so far
}

// New registers every catalog metric. logger may be nil.
func New(logger *slog.Logger) *Registry {
	if logger == nil {
		logger = slog.Default()
	}
	r := &Registry{prom: prometheus.NewRegistry(), logger: logger, byName: map[Name]*entry{}}
	r.fleet = newFleet(r)
	for _, def := range definitions {
		switch {
		case def.Origin == OriginDesktop:
			r.fleet.define(def)
		case scrapeTime[def.Name]:
			// Collected from live state at scrape time instead of recorded.
		default:
			r.byName[def.Name] = r.register(def)
		}
	}
	r.prom.MustRegister(r.fleet)
	return r
}

func (r *Registry) register(def Definition) *entry {
	e := &entry{def: def, allowed: make([]map[string]struct{}, len(def.Labels)), open: make([]map[string]struct{}, len(def.Labels))}
	names := make([]string, len(def.Labels))
	for i, label := range def.Labels {
		names[i] = label.Name
		if label.Open {
			e.open[i] = map[string]struct{}{}
			continue
		}
		e.allowed[i] = make(map[string]struct{}, len(label.Values))
		for _, value := range label.Values {
			e.allowed[i][value] = struct{}{}
		}
	}
	switch def.Kind {
	case Counter:
		e.counter = prometheus.NewCounterVec(prometheus.CounterOpts{Name: string(def.Name), Help: def.Help}, names)
		r.prom.MustRegister(e.counter)
	case Gauge:
		e.gauge = prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: string(def.Name), Help: def.Help}, names)
		r.prom.MustRegister(e.gauge)
	case Histogram:
		e.histogram = prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: string(def.Name), Help: def.Help, Buckets: def.Buckets}, names)
		r.prom.MustRegister(e.histogram)
	}
	return e
}

// Inc adds one to a counter, or to a gauge.
func (r *Registry) Inc(name Name, labels Labels) { r.Add(name, 1, labels) }

// Add adds a non-negative amount to a counter, or any amount to a gauge.
func (r *Registry) Add(name Name, delta float64, labels Labels) {
	e, values := r.resolve(name, labels, delta)
	if e == nil {
		return
	}
	switch {
	case e.counter != nil && delta >= 0:
		e.counter.WithLabelValues(values...).Add(delta)
	case e.gauge != nil:
		e.gauge.WithLabelValues(values...).Add(delta)
	default:
		r.reject(name, rejectInvalidValue)
	}
}

// Set assigns a gauge.
func (r *Registry) Set(name Name, value float64, labels Labels) {
	e, values := r.resolve(name, labels, value)
	if e == nil {
		return
	}
	if e.gauge == nil {
		r.reject(name, rejectInvalidValue)
		return
	}
	e.gauge.WithLabelValues(values...).Set(value)
}

// Observe records one histogram sample.
func (r *Registry) Observe(name Name, value float64, labels Labels) {
	e, values := r.resolve(name, labels, value)
	if e == nil {
		return
	}
	if e.histogram == nil || value < 0 {
		r.reject(name, rejectInvalidValue)
		return
	}
	e.histogram.WithLabelValues(values...).Observe(value)
}

// resolve validates one record and returns its metric and ordered label values,
// or nil after counting the refusal.
func (r *Registry) resolve(name Name, labels Labels, value float64) (*entry, []string) {
	if r == nil {
		return nil, nil
	}
	e, ok := r.byName[name]
	if !ok {
		r.reject(name, rejectUnknownMetric)
		return nil, nil
	}
	if math.IsNaN(value) || math.IsInf(value, 0) {
		r.reject(name, rejectInvalidValue)
		return nil, nil
	}
	if len(labels) != len(e.def.Labels) {
		r.reject(name, rejectInvalidLabels)
		return nil, nil
	}
	values := make([]string, len(e.def.Labels))
	for i, label := range e.def.Labels {
		value, present := labels[label.Name]
		if !present {
			r.reject(name, rejectInvalidLabels)
			return nil, nil
		}
		if label.Open {
			if !openValue.MatchString(value) {
				r.reject(name, rejectInvalidLabels)
				return nil, nil
			}
			value = e.admitOpen(i, label.Limit, value)
		} else if _, allowed := e.allowed[i][value]; !allowed {
			r.reject(name, rejectInvalidLabels)
			return nil, nil
		}
		values[i] = value
	}
	return e, values
}

// admitOpen returns value while the label has room for it, and "other" after.
func (e *entry) admitOpen(index, limit int, value string) string {
	e.mu.Lock()
	defer e.mu.Unlock()
	seen := e.open[index]
	if _, ok := seen[value]; ok {
		return value
	}
	if len(seen) >= limit {
		return overflowValue
	}
	seen[value] = struct{}{}
	return value
}

// reject counts a refused server-side record and logs the first of each kind up
// to maxWarned. It never recurses: exec_metrics_rejected_total is written directly.
func (r *Registry) reject(name Name, reason rejectReason) {
	r.rejectClient(reason)
	key := string(name) + "/" + string(reason)
	if _, seen := r.warned.Load(key); seen {
		return
	}
	for {
		cur := r.warnedCount.Load()
		if cur >= maxWarned {
			return
		}
		if r.warnedCount.CompareAndSwap(cur, cur+1) {
			break
		}
	}
	if _, seen := r.warned.LoadOrStore(key, struct{}{}); seen {
		r.warnedCount.Add(-1)
		return
	}
	r.logger.Warn("metric record refused", "metric", string(name), "reason", string(reason))
}

// rejectClient counts an invalid desktop batch or sample without logging or
// growing server-side warning state from client-supplied strings.
func (r *Registry) rejectClient(reason rejectReason) {
	if e := r.byName[MetricsRejectedTotal]; e != nil {
		e.counter.WithLabelValues(string(reason)).Inc()
	}
}
