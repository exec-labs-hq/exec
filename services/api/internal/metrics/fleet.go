package metrics

import (
	"errors"
	"math"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/prometheus/client_golang/prometheus"
)

// Wire limits for one desktop batch. They bound memory and the damage a
// misbehaving or hostile client can do before validation drops its records.
const (
	// maxIncrement caps one counter delta or histogram bucket count. A real
	// install flushes a minute of events, far below this.
	maxIncrement = 1_000_000
	maxSum       = 1e12
	// maxSeries bounds the aggregated desktop series. The catalog already bounds
	// them far lower; this is the backstop if it ever does not.
	maxSeries = 8192
)

// ErrInvalidBatch means the batch as a whole could not be read.
var ErrInvalidBatch = errors.New("invalid metric batch")

// Sample is one desktop metric delta. A counter carries Value; a histogram
// carries Buckets (one count per catalog bucket, plus a final overflow count,
// not cumulative) and Sum.
type Sample struct {
	Name    string            `json:"n"`
	Labels  map[string]string `json:"l,omitempty"`
	Value   float64           `json:"v,omitempty"`
	Buckets []uint64          `json:"b,omitempty"`
	Sum     float64           `json:"s,omitempty"`
}

// Batch is what a desktop install uploads: only deltas since its last upload.
type Batch struct {
	Version int      `json:"v"`
	Samples []Sample `json:"samples"`
}

// fleet merges deltas from every desktop install into fleet-wide series. It is
// a Collector because a Prometheus histogram cannot be fed pre-bucketed counts.
type fleet struct {
	owner  *Registry
	defs   map[Name]Definition
	mu     sync.Mutex
	series map[string]*series
}

type series struct {
	def     Definition
	values  []string
	counter float64
	buckets []uint64
	sum     float64
}

func newFleet(owner *Registry) *fleet {
	return &fleet{owner: owner, defs: map[Name]Definition{}, series: map[string]*series{}}
}

func (f *fleet) define(def Definition) { f.defs[def.Name] = def }

// Validate checks batch-level invariants before any sample is merged.
func (b Batch) Validate() error {
	if b.Version != 1 || len(b.Samples) == 0 || len(b.Samples) > MaxBatchSamples || hasDuplicateSeries(b.Samples) {
		return ErrInvalidBatch
	}
	return nil
}

// Ingest merges a batch and returns the samples it accepted. Invalid samples
// are dropped one by one and counted; only a malformed batch is an error.
func (r *Registry) Ingest(batch Batch) ([]Sample, error) {
	if r == nil {
		return nil, nil
	}
	if err := batch.Validate(); err != nil {
		r.rejectClient(rejectBatchInvalid)
		return nil, err
	}
	accepted := make([]Sample, 0, len(batch.Samples))
	for _, sample := range batch.Samples {
		if reason := r.fleet.merge(sample); reason != "" {
			r.rejectClient(reason)
			continue
		}
		accepted = append(accepted, sample)
	}
	return accepted, nil
}

func hasDuplicateSeries(samples []Sample) bool {
	seen := make(map[string]struct{}, len(samples))
	for _, sample := range samples {
		key := canonicalSeriesKey(sample)
		if _, exists := seen[key]; exists {
			return true
		}
		seen[key] = struct{}{}
	}
	return false
}

func canonicalSeriesKey(sample Sample) string {
	if len(sample.Labels) == 0 {
		return sample.Name
	}
	keys := make([]string, 0, len(sample.Labels))
	for k := range sample.Labels {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString(strconv.Itoa(len(sample.Name)))
	b.WriteByte(':')
	b.WriteString(sample.Name)
	for _, k := range keys {
		v := sample.Labels[k]
		b.WriteByte('|')
		b.WriteString(strconv.Itoa(len(k)))
		b.WriteByte(':')
		b.WriteString(k)
		b.WriteByte('=')
		b.WriteString(strconv.Itoa(len(v)))
		b.WriteByte(':')
		b.WriteString(v)
	}
	return b.String()
}

func (f *fleet) merge(sample Sample) rejectReason {
	def, ok := f.defs[Name(sample.Name)]
	if !ok {
		return rejectUnknownMetric
	}
	values, ok := closedValues(def, sample.Labels)
	if !ok {
		return rejectInvalidLabels
	}
	switch def.Kind {
	case Counter:
		if !validIncrement(sample.Value) || sample.Value == 0 || sample.Sum != 0 || len(sample.Buckets) > 0 {
			return rejectInvalidValue
		}
	case Histogram:
		if len(sample.Buckets) != len(def.Buckets)+1 {
			return rejectBucketMismatch
		}
		if !validHistogram(sample, def.Buckets) {
			return rejectInvalidValue
		}
	}
	key := string(def.Name) + "\xff" + strings.Join(values, "\xff")
	f.mu.Lock()
	defer f.mu.Unlock()
	s, exists := f.series[key]
	if !exists {
		if len(f.series) >= maxSeries {
			return rejectSeriesLimit
		}
		s = &series{def: def, values: values, buckets: make([]uint64, len(def.Buckets)+1)}
		f.series[key] = s
	}
	s.counter += sample.Value
	s.sum += sample.Sum
	for i, count := range sample.Buckets {
		s.buckets[i] += count
	}
	return ""
}

// closedValues orders label values by the definition. Desktop labels are always closed.
func closedValues(def Definition, labels map[string]string) ([]string, bool) {
	if len(labels) != len(def.Labels) {
		return nil, false
	}
	values := make([]string, len(def.Labels))
	for i, label := range def.Labels {
		value, present := labels[label.Name]
		if !present || !contains(label.Values, value) {
			return nil, false
		}
		values[i] = value
	}
	return values, true
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func validIncrement(value float64) bool {
	return !math.IsNaN(value) && value >= 0 && value <= maxIncrement
}

func validHistogram(sample Sample, bounds []float64) bool {
	if sample.Value != 0 || math.IsNaN(sample.Sum) || sample.Sum < 0 || sample.Sum > maxSum {
		return false
	}
	var total uint64
	var lower, upper float64
	for i, count := range sample.Buckets {
		if count > maxIncrement {
			return false
		}
		total += count
		if i > 0 {
			lower += float64(count) * bounds[i-1]
		}
		if i < len(bounds) {
			upper += float64(count) * bounds[i]
		}
	}
	// Clients accumulate observations in floating point. Permit only the
	// worst-case relative rounding error for this bounded observation count.
	roundoff := float64(total) * (math.Nextafter(1, 2) - 1)
	if total == 0 || sample.Sum < lower*(1-roundoff) {
		return false
	}
	return sample.Buckets[len(bounds)] > 0 || sample.Sum <= upper*(1+roundoff)
}

// Describe sends nothing: the fleet series are created at run time, which makes
// this an unchecked collector, as Prometheus allows.
func (f *fleet) Describe(chan<- *prometheus.Desc) {}

// Collect emits every aggregated series in a stable order.
func (f *fleet) Collect(ch chan<- prometheus.Metric) {
	f.mu.Lock()
	snapshot := make([]series, 0, len(f.series))
	for _, s := range f.series {
		copied := *s
		copied.buckets = append([]uint64(nil), s.buckets...)
		snapshot = append(snapshot, copied)
	}
	f.mu.Unlock()
	sort.Slice(snapshot, func(i, j int) bool {
		if snapshot[i].def.Name != snapshot[j].def.Name {
			return snapshot[i].def.Name < snapshot[j].def.Name
		}
		return strings.Join(snapshot[i].values, "\xff") < strings.Join(snapshot[j].values, "\xff")
	})
	for _, s := range snapshot {
		desc := prometheus.NewDesc(string(s.def.Name), s.def.Help, labelNames(s.def), nil)
		switch s.def.Kind {
		case Counter:
			ch <- prometheus.MustNewConstMetric(desc, prometheus.CounterValue, s.counter, s.values...)
		case Histogram:
			cumulative := make(map[float64]uint64, len(s.def.Buckets))
			var running uint64
			for i, bound := range s.def.Buckets {
				running += s.buckets[i]
				cumulative[bound] = running
			}
			running += s.buckets[len(s.def.Buckets)]
			ch <- prometheus.MustNewConstHistogram(desc, running, s.sum, cumulative, s.values...)
		}
	}
}

func labelNames(def Definition) []string {
	names := make([]string, len(def.Labels))
	for i, label := range def.Labels {
		names[i] = label.Name
	}
	return names
}
