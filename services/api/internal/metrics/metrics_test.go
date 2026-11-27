package metrics

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestRegistry() *Registry { return New(slog.New(slog.NewTextHandler(io.Discard, nil))) }

// scrape returns the Prometheus exposition text.
func scrape(t *testing.T, r *Registry) string {
	t.Helper()
	recorder := httptest.NewRecorder()
	r.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	body, err := io.ReadAll(recorder.Result().Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func expectLine(t *testing.T, text, line string) {
	t.Helper()
	if !strings.Contains(text, line+"\n") {
		t.Fatalf("missing line %q in:\n%s", line, text)
	}
}

func TestNilRegistryRecordsNothing(t *testing.T) {
	var r *Registry
	r.Inc(APIPanicsTotal, nil)
	r.Observe(APIHTTPRequestDurationSeconds, 1, Labels{"route": "/x"})
	if _, err := r.Ingest(Batch{Version: 1}); err != nil {
		t.Fatalf("nil registry Ingest = %v", err)
	}
	r.HTTP(http.NotFoundHandler())
}

func TestRecordsCounterGaugeAndHistogram(t *testing.T) {
	r := newTestRegistry()
	r.Add(APIInferenceCostUSDTotal, 0.5, Labels{"operation": "completion", "model": "fast"})
	r.Add(APIVoiceSessionsActive, 2, nil)
	r.Add(APIVoiceSessionsActive, -1, nil)
	r.Observe(APIVoiceSessionDurationSeconds, 45, nil)
	text := scrape(t, r)
	expectLine(t, text, `exec_api_inference_cost_usd_total{model="fast",operation="completion"} 0.5`)
	expectLine(t, text, `exec_api_voice_sessions_active 1`)
	expectLine(t, text, `exec_api_voice_session_duration_seconds_bucket{le="60"} 1`)
	expectLine(t, text, `exec_api_voice_session_duration_seconds_count 1`)
}

func TestRefusesRecordsThatBreakTheCatalog(t *testing.T) {
	r := newTestRegistry()
	r.Inc("exec_api_not_a_metric", nil)                                              // unknown_metric
	r.Inc(APIInferenceRefusalsTotal, Labels{"reason": "made_up"})                    // invalid_labels: value outside the set
	r.Inc(APIInferenceRefusalsTotal, Labels{"reason": "rate_limited", "extra": "x"}) // invalid_labels: extra label
	r.Inc(APIInferenceRefusalsTotal, nil)                                            // invalid_labels: missing label
	r.Add(APIInferenceRefusalsTotal, -1, Labels{"reason": "rate_limited"})           // invalid_value: counters never go down
	r.Observe(APIVoiceSessionDurationSeconds, -1, nil)                               // invalid_value
	r.Inc(APIHTTPRequestsTotal, Labels{"route": "has space", "status_class": "2xx"}) // invalid_labels: open value shape
	text := scrape(t, r)
	expectLine(t, text, `exec_metrics_rejected_total{reason="unknown_metric"} 1`)
	expectLine(t, text, `exec_metrics_rejected_total{reason="invalid_labels"} 4`)
	expectLine(t, text, `exec_metrics_rejected_total{reason="invalid_value"} 2`)
	if strings.Contains(text, "made_up") || strings.Contains(text, `route="has space"`) {
		t.Fatalf("a refused value reached the exposition:\n%s", text)
	}
}

func TestOpenLabelCollapsesPastItsLimit(t *testing.T) {
	r := newTestRegistry()
	limit := 0
	for _, label := range definitionFor(APIInferenceTokensTotal).Labels {
		if label.Name == "model" {
			limit = label.Limit
		}
	}
	for i := 0; i < limit+5; i++ {
		r.Add(APIInferenceTokensTotal, 1, Labels{"model": "m" + strings.Repeat("x", i), "meter": "input"})
	}
	text := scrape(t, r)
	expectLine(t, text, `exec_api_inference_tokens_total{meter="input",model="other"} 5`)
	// A value admitted before the limit keeps recording under its own name.
	r.Add(APIInferenceTokensTotal, 1, Labels{"model": "m", "meter": "input"})
	expectLine(t, scrape(t, r), `exec_api_inference_tokens_total{meter="input",model="m"} 2`)
}

func TestWatchPoolReadsStateAtScrapeTime(t *testing.T) {
	r := newTestRegistry()
	stats := PoolStats{Idle: 3, InUse: 1, Max: 10}
	r.WatchPool(func() PoolStats { return stats })
	expectLine(t, scrape(t, r), `exec_api_db_pool_connections{state="in_use"} 1`)
	stats.InUse = 7
	expectLine(t, scrape(t, r), `exec_api_db_pool_connections{state="in_use"} 7`)
}

func warnedEntries(r *Registry) int {
	count := 0
	r.warned.Range(func(_, _ any) bool {
		count++
		return true
	})
	return count
}

func TestServerRejectWarnedMapIsBounded(t *testing.T) {
	r := newTestRegistry()
	for i := range 400 {
		r.Inc(Name(fmt.Sprintf("exec_api_unknown_%d", i)), nil)
	}
	expectLine(t, scrape(t, r), `exec_metrics_rejected_total{reason="unknown_metric"} 400`)
	if got := warnedEntries(r); got > 256 {
		t.Fatalf("warned entries = %d, want at most 256", got)
	}
}
