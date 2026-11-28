package metrics

import (
	"math"
	"strings"
	"testing"
)

func TestHistogramSumMatchesBucketOccupancy(t *testing.T) {
	def := definitionFor(AppCloudRequestDurationSeconds)
	var roundedUpper float64
	for range 15 {
		roundedUpper += 0.05
	}
	for _, tc := range []struct {
		name   string
		counts map[int]uint64
		sum    float64
		valid  bool
	}{
		{"first bucket zero", map[int]uint64{0: 1}, 0, true},
		{"first bucket upper edge", map[int]uint64{0: 1}, 0.05, true},
		{"first bucket poisoned sum", map[int]uint64{0: 1}, maxSum, false},
		{"finite bucket above upper", map[int]uint64{2: 3}, 0.751, false},
		{"finite bucket below lower", map[int]uint64{2: 3}, 0.299, false},
		{"finite bucket upper edge", map[int]uint64{2: 3}, 0.75, true},
		{"mixed occupancy below lower", map[int]uint64{0: 2, 2: 3}, 0.29, false},
		{"mixed occupancy above upper", map[int]uint64{0: 2, 2: 3}, 0.86, false},
		{"mixed occupancy valid", map[int]uint64{0: 2, 2: 3}, 0.65, true},
		{"overflow below lower", map[int]uint64{len(def.Buckets): 2}, 59, false},
		{"overflow unbounded upper", map[int]uint64{len(def.Buckets): 2}, maxSum, true},
		{"overflow plus finite below lower", map[int]uint64{2: 3, len(def.Buckets): 1}, 30.2, false},
		{"empty nonzero sum", nil, 1, false},
		{"nonfinite", map[int]uint64{0: 1}, math.Inf(1), false},
		{"rounded decimal upper", map[int]uint64{0: 15}, roundedUpper, true},
		{"open lower conservatively allowed", map[int]uint64{2: 3}, 0.3, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := newTestRegistry()
			buckets := make([]uint64, len(def.Buckets)+1)
			for i, count := range tc.counts {
				buckets[i] = count
			}
			sample := Sample{Name: string(def.Name), Labels: map[string]string{"outcome": "ok"}, Buckets: buckets, Sum: tc.sum}
			accepted, err := r.Ingest(Batch{Version: 1, Samples: []Sample{sample}})
			if err != nil {
				t.Fatal(err)
			}
			if got := len(accepted) == 1; got != tc.valid {
				t.Fatalf("accepted = %t, want %t for sum %g and buckets %v", got, tc.valid, tc.sum, buckets)
			}
			if !tc.valid {
				text := scrape(t, r)
				expectLine(t, text, `exec_metrics_rejected_total{reason="invalid_value"} 1`)
				if strings.Contains(text, "exec_app_cloud_request_duration_seconds_sum") {
					t.Fatal("infeasible sum reached the fleet histogram")
				}
			}
		})
	}
}
