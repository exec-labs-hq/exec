package metrics

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

func counter(name Name, value float64, labels map[string]string) Sample {
	return Sample{Name: string(name), Value: value, Labels: labels}
}

func TestIngestMergesDesktopDeltasAcrossBatches(t *testing.T) {
	r := newTestRegistry()
	for range 2 {
		accepted, err := r.Ingest(Batch{Version: 1, Samples: []Sample{
			counter(AppCloudRequestsTotal, 3, map[string]string{"outcome": "ok"}),
			counter(AppLaunchesTotal, 1, nil),
		}})
		if err != nil || len(accepted) != 2 {
			t.Fatalf("Ingest = %d accepted, %v", len(accepted), err)
		}
	}
	text := scrape(t, r)
	expectLine(t, text, `exec_app_cloud_requests_total{outcome="ok"} 6`)
	expectLine(t, text, `exec_app_launches_total 2`)
}

func TestIngestMergesHistogramsIntoCumulativeBuckets(t *testing.T) {
	r := newTestRegistry()
	def := definitionFor(AppCloudRequestDurationSeconds)
	buckets := make([]uint64, len(def.Buckets)+1)
	buckets[0], buckets[2], buckets[len(def.Buckets)] = 1, 2, 1 // le=0.05, le=0.25, overflow
	sample := Sample{Name: string(def.Name), Labels: map[string]string{"outcome": "ok"}, Buckets: buckets, Sum: 40.5}
	for range 2 {
		if _, err := r.Ingest(Batch{Version: 1, Samples: []Sample{sample}}); err != nil {
			t.Fatal(err)
		}
	}
	text := scrape(t, r)
	expectLine(t, text, `exec_app_cloud_request_duration_seconds_bucket{outcome="ok",le="0.05"} 2`)
	expectLine(t, text, `exec_app_cloud_request_duration_seconds_bucket{outcome="ok",le="0.25"} 6`)
	expectLine(t, text, `exec_app_cloud_request_duration_seconds_bucket{outcome="ok",le="+Inf"} 8`)
	expectLine(t, text, `exec_app_cloud_request_duration_seconds_sum{outcome="ok"} 81`)
	expectLine(t, text, `exec_app_cloud_request_duration_seconds_count{outcome="ok"} 8`)
}

func TestIngestDropsOnlyTheInvalidSamples(t *testing.T) {
	r := newTestRegistry()
	histogram := definitionFor(AppCloudRequestDurationSeconds)
	accepted, err := r.Ingest(Batch{Version: 1, Samples: []Sample{
		counter(AppLaunchesTotal, 1, nil),
		counter("exec_app_not_real_total", 1, nil),                                                               // unknown_metric
		counter(AppCloudRequestsTotal, 1, map[string]string{"outcome": "weird"}),                                 // invalid_labels
		counter(AppCloudRequestsTotal, 1, map[string]string{"outcome": "ok", "user": "alice"}),                   // invalid_labels: extra
		counter(AppIPCTimeoutsTotal, -5, nil),                                                                    // invalid_value
		counter(UIErrorToastsTotal, 1e12, nil),                                                                   // invalid_value: absurd delta
		{Name: string(AppUncleanExitsTotal), Value: 1, Sum: 2},                                                   // invalid_value: counter with sum
		counter(APIPanicsTotal, 1, nil),                                                                          // an API metric is not accepted from a desktop
		{Name: string(histogram.Name), Labels: map[string]string{"outcome": "ok"}, Buckets: []uint64{1}, Sum: 1}, // bucket_mismatch
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(accepted) != 1 || accepted[0].Name != string(AppLaunchesTotal) {
		t.Fatalf("accepted = %+v, want only the launch", accepted)
	}
	text := scrape(t, r)
	expectLine(t, text, `exec_metrics_rejected_total{reason="unknown_metric"} 2`)
	expectLine(t, text, `exec_metrics_rejected_total{reason="invalid_labels"} 2`)
	expectLine(t, text, `exec_metrics_rejected_total{reason="invalid_value"} 3`)
	expectLine(t, text, `exec_metrics_rejected_total{reason="bucket_mismatch"} 1`)
	if strings.Contains(text, "alice") {
		t.Fatal("a refused label value reached the exposition")
	}
}

func TestIngestRefusesAMalformedBatch(t *testing.T) {
	r := newTestRegistry()
	tooMany := make([]Sample, MaxBatchSamples+1)
	for i := range tooMany {
		tooMany[i] = counter(AppLaunchesTotal, 1, nil)
	}
	for name, batch := range map[string]Batch{
		"wrong version": {Version: 2, Samples: []Sample{counter(AppLaunchesTotal, 1, nil)}},
		"empty":         {Version: 1},
		"too many":      {Version: 1, Samples: tooMany},
	} {
		if _, err := r.Ingest(batch); !errors.Is(err, ErrInvalidBatch) {
			t.Errorf("%s: err = %v, want ErrInvalidBatch", name, err)
		}
	}
	expectLine(t, scrape(t, r), `exec_metrics_rejected_total{reason="batch_invalid"} 3`)
	if strings.Contains(scrape(t, r), "exec_app_launches_total") {
		t.Fatal("a refused batch must record nothing")
	}
}

func TestIngestUnknownMetricsDoNotLogOrGrowWarned(t *testing.T) {
	var logs bytes.Buffer
	r := New(slog.New(slog.NewTextHandler(&logs, nil)))
	samples := make([]Sample, MaxBatchSamples)
	for i := range samples {
		samples[i] = counter(Name(fmt.Sprintf("exec_unknown_%03d_total", i)), 1, nil)
	}
	accepted, err := r.Ingest(Batch{Version: 1, Samples: samples})
	if err != nil || len(accepted) != 0 {
		t.Fatalf("Ingest = %d accepted, err = %v", len(accepted), err)
	}
	if logs.Len() != 0 {
		t.Fatalf("client validation mistakes must not log server warnings: %s", logs.String())
	}
	if got := warnedEntries(r); got != 0 {
		t.Fatalf("warned entries = %d, want 0", got)
	}
	expectLine(t, scrape(t, r), fmt.Sprintf(`exec_metrics_rejected_total{reason="unknown_metric"} %d`, MaxBatchSamples))
}

func TestIngestRefusesBatchWithDuplicateSeries(t *testing.T) {
	r := newTestRegistry()
	cases := map[string]Batch{
		"single label": {Version: 1, Samples: []Sample{
			counter(AppLaunchesTotal, 1, nil),
			counter(UIFeatureUsedTotal, 2, map[string]string{"feature": "canvas"}),
			counter(UIFeatureUsedTotal, 1, map[string]string{"feature": "canvas"}),
		}},
		"multi label": {Version: 1, Samples: []Sample{
			counter(AppLaunchesTotal, 1, nil),
			counter(AgentTurnsTotal, 1, map[string]string{"harness": "codex", "outcome": "completed"}),
			counter(AgentTurnsTotal, 2, map[string]string{"outcome": "completed", "harness": "codex"}),
		}},
	}
	for name, batch := range cases {
		if _, err := r.Ingest(batch); !errors.Is(err, ErrInvalidBatch) {
			t.Errorf("%s: err = %v, want ErrInvalidBatch", name, err)
		}
	}
	text := scrape(t, r)
	expectLine(t, text, `exec_metrics_rejected_total{reason="batch_invalid"} 2`)
	if strings.Contains(text, "exec_app_launches_total") {
		t.Fatal("a batch with duplicate series must record nothing")
	}
}
