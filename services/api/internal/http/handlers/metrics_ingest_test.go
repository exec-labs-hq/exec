package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/appactivity"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/metrics"
)

type fakeActivity struct {
	got     []appactivity.Activity
	ctxErr  error
	bounded bool
	err     error
}

func (f *fakeActivity) Record(ctx context.Context, a appactivity.Activity) error {
	f.got = append(f.got, a)
	f.ctxErr = ctx.Err()
	_, f.bounded = ctx.Deadline()
	return f.err
}

const installID = "0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11"

func ingestRequest(t *testing.T, body string, authenticated bool) *http.Request {
	t.Helper()
	request := httptest.NewRequest(http.MethodPost, "/v1/telemetry/metrics", strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	if authenticated {
		request = request.WithContext(authmw.WithAuth(request.Context(), authmw.AuthContext{UserID: "user_abc", ActiveOrganizationID: "org_123"}))
	}
	return request
}

func newIngest(activity ActivityRecorder) (*MetricsIngest, *metrics.Registry) {
	registry := metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	return &MetricsIngest{Metrics: registry, Activity: activity}, registry
}

func scrapeText(t *testing.T, registry *metrics.Registry) string {
	t.Helper()
	recorder := httptest.NewRecorder()
	registry.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return recorder.Body.String()
}

const validBatch = `{"v":1,"install_id":"` + installID + `","app_version":"0.4.1","os":"macos","samples":[` +
	`{"n":"exec_app_launches_total","v":1},` +
	`{"n":"exec_ui_feature_used_total","l":{"feature":"canvas"},"v":3},` +
	`{"n":"exec_ui_feature_used_total","l":{"feature":"terminal"},"v":1}]}`

func TestIngestMergesAndRecordsActivity(t *testing.T) {
	activity := &fakeActivity{}
	handler, registry := newIngest(activity)
	response := httptest.NewRecorder()
	handler.Handle(response, ingestRequest(t, validBatch, true))
	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body)
	}
	if len(activity.got) != 1 {
		t.Fatalf("activity records = %d", len(activity.got))
	}
	got := activity.got[0]
	if got.UserID != "user_abc" || got.OrganizationID != "org_123" || got.InstallID != installID {
		t.Fatalf("identity must come from the verified session: %+v", got)
	}
	if len(got.Features) != 2 || got.Features[0] != "canvas" || got.Features[1] != "terminal" {
		t.Fatalf("features = %v, want distinct [canvas terminal]", got.Features)
	}
	text := scrapeText(t, registry)
	for _, line := range []string{`exec_app_launches_total 1`, `exec_ui_feature_used_total{feature="canvas"} 3`, `exec_api_metrics_ingest_batches_total{result="accepted"} 1`} {
		if !strings.Contains(text, line+"\n") {
			t.Errorf("missing %q", line)
		}
	}
}

func TestIngestRefusesBadRequestsWithoutRecordingAnything(t *testing.T) {
	cases := map[string]string{
		"unknown field":   strings.Replace(validBatch, `"os":"macos"`, `"os":"macos","user_id":"user_other"`, 1),
		"bad install id":  strings.Replace(validBatch, installID, "not-a-uuid", 1),
		"bad os":          strings.Replace(validBatch, `"macos"`, `"beos"`, 1),
		"wrong version":   strings.Replace(validBatch, `"v":1,"install_id"`, `"v":2,"install_id"`, 1),
		"not json":        `{`,
		"trailing second": validBatch + validBatch,
	}
	for name, body := range cases {
		activity := &fakeActivity{}
		handler, registry := newIngest(activity)
		response := httptest.NewRecorder()
		handler.Handle(response, ingestRequest(t, body, true))
		if response.Code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", name, response.Code)
		}
		if len(activity.got) != 0 || strings.Contains(scrapeText(t, registry), "exec_app_launches_total") {
			t.Errorf("%s: a refused request recorded data", name)
		}
	}
}

func TestIngestRequiresAuthentication(t *testing.T) {
	handler, _ := newIngest(&fakeActivity{})
	response := httptest.NewRecorder()
	handler.Handle(response, ingestRequest(t, validBatch, false))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", response.Code)
	}
}

func TestIngestSucceedsWhenActivityCannotBeSaved(t *testing.T) {
	// The batch is already merged, so failing the request would make the desktop send it again.
	handler, registry := newIngest(&fakeActivity{err: errors.New("database down")})
	response := httptest.NewRecorder()
	handler.Handle(response, ingestRequest(t, validBatch, true))
	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", response.Code)
	}
	if !strings.Contains(scrapeText(t, registry), "exec_app_launches_total 1\n") {
		t.Fatal("the batch was not merged")
	}
}

func TestIngestRateLimitsOnePersonWithoutAffectingAnother(t *testing.T) {
	handler, registry := newIngest(&fakeActivity{})
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	handler.now = func() time.Time { return clock }
	send := func(user string) *httptest.ResponseRecorder {
		request := ingestRequest(t, validBatch, true)
		request = request.WithContext(authmw.WithAuth(request.Context(), authmw.AuthContext{UserID: user}))
		response := httptest.NewRecorder()
		handler.Handle(response, request)
		return response
	}
	if got := send("user_a").Code; got != http.StatusNoContent {
		t.Fatalf("first = %d", got)
	}
	limited := send("user_a")
	if limited.Code != http.StatusTooManyRequests || limited.Header().Get("Retry-After") == "" {
		t.Fatalf("second = %d, retry-after %q", limited.Code, limited.Header().Get("Retry-After"))
	}
	if got := send("user_b").Code; got != http.StatusNoContent {
		t.Fatalf("another person = %d", got)
	}
	clock = clock.Add(ingestInterval)
	if got := send("user_a").Code; got != http.StatusNoContent {
		t.Fatalf("after the interval = %d", got)
	}
	// A refused request must not have merged: only the three accepted batches count.
	if !strings.Contains(scrapeText(t, registry), "exec_app_launches_total 3\n") {
		t.Fatal("rate-limited request was merged")
	}
}

func TestIngestInvalidRequestsDoNotConsumeRateLimitSlot(t *testing.T) {
	handler, _ := newIngest(&fakeActivity{})
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	handler.now = func() time.Time { return clock }
	for _, bad := range []string{
		`{`,
		strings.Replace(validBatch, installID, "not-a-uuid", 1),
		strings.Replace(validBatch, `"v":1,"install_id"`, `"v":2,"install_id"`, 1),
	} {
		res := httptest.NewRecorder()
		handler.Handle(res, ingestRequest(t, bad, true))
		if res.Code != http.StatusBadRequest {
			t.Fatalf("bad request status = %d, want 400", res.Code)
		}
	}
	res := httptest.NewRecorder()
	handler.Handle(res, ingestRequest(t, validBatch, true))
	if res.Code != http.StatusNoContent {
		t.Fatalf("valid batch after bad requests status = %d, want 204", res.Code)
	}
}

func TestIngestLimiterCapsTrackedUsers(t *testing.T) {
	handler, _ := newIngest(&fakeActivity{})
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	handler.now = func() time.Time { return clock }
	for i := range maxTrackedUsers + 500 {
		if wait := handler.admit(fmt.Sprintf("user_%d", i)); wait != 0 {
			t.Fatalf("user_%d unexpectedly rate-limited: %v", i, wait)
		}
		if len(handler.last) > maxTrackedUsers {
			t.Fatalf("len(last) = %d exceeded maxTrackedUsers (%d)", len(handler.last), maxTrackedUsers)
		}
	}
	if wait := handler.admit(fmt.Sprintf("user_%d", maxTrackedUsers+499)); wait == 0 {
		t.Fatal("most recent user must still be rate-limited")
	}
	if wait := handler.admit("user_0"); wait != 0 {
		t.Fatal("oldest user must have been evicted to stay within maxTrackedUsers")
	}
}

func TestIngestActivitySurvivesClientDisconnect(t *testing.T) {
	activity := &fakeActivity{}
	handler, _ := newIngest(activity)
	req := ingestRequest(t, validBatch, true)
	canceled, cancel := context.WithCancel(req.Context())
	cancel()
	req = req.WithContext(canceled)
	res := httptest.NewRecorder()
	handler.Handle(res, req)
	if res.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", res.Code)
	}
	if len(activity.got) != 1 || activity.ctxErr != nil || !activity.bounded {
		t.Fatalf("activity recorded=%d ctxErr=%v bounded=%v", len(activity.got), activity.ctxErr, activity.bounded)
	}
}

func TestIngestRefusesDuplicateSeriesAndAcceptsSplitMultiChunkSeries(t *testing.T) {
	dup := `{"v":1,"install_id":"` + installID + `","app_version":"0.4.1","os":"macos","samples":[` +
		`{"n":"exec_ui_feature_used_total","l":{"feature":"canvas"},"v":2},` +
		`{"n":"exec_ui_feature_used_total","l":{"feature":"canvas"},"v":1}]}`
	handler, registry := newIngest(&fakeActivity{})
	clock := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	handler.now = func() time.Time { return clock }
	res := httptest.NewRecorder()
	handler.Handle(res, ingestRequest(t, dup, true))
	if res.Code != http.StatusBadRequest {
		t.Fatalf("duplicate series status = %d, want 400", res.Code)
	}

	harnesses := []string{"claude_code", "codex", "pi", "opencode", "copilot", "cursor", "kimi_code", "grok_build", "omp", "antigravity_cli", "hermes", "muse_code", "other"}
	operations := []string{"create", "resume"}
	outcomes := []string{"ready", "reused", "identity_conflict", "duplicate_create", "unknown_harness", "not_installed", "needs_sign_in", "incompatible_version", "unknown_session", "unsupported_capability", "invalid_request", "capacity_exhausted"}
	var all []metrics.Sample
	for _, h := range harnesses {
		for _, op := range operations {
			for _, out := range outcomes {
				all = append(all, metrics.Sample{
					Name:   string(metrics.AgentSessionOperationsTotal),
					Labels: map[string]string{"harness": h, "operation": op, "outcome": out},
					Value:  1,
				})
			}
		}
	}
	// 312 > MaxBatchSamples (256), split into 256 + 56.
	for idx, chunk := range [][]metrics.Sample{all[:metrics.MaxBatchSamples], all[metrics.MaxBatchSamples:]} {
		if idx > 0 {
			clock = clock.Add(ingestInterval)
		}
		payload, err := json.Marshal(metricsIngestRequest{
			Batch: metrics.Batch{Version: 1, Samples: chunk}, InstallID: installID, AppVersion: "0.4.1", OS: "macos",
		})
		if err != nil {
			t.Fatal(err)
		}
		chunkRes := httptest.NewRecorder()
		handler.Handle(chunkRes, ingestRequest(t, string(payload), true))
		if chunkRes.Code != http.StatusNoContent {
			t.Fatalf("chunk %d status = %d, body = %s", idx, chunkRes.Code, chunkRes.Body.String())
		}
	}
	text := scrapeText(t, registry)
	if got := strings.Count(text, "exec_agent_session_operations_total{"); got != len(all) {
		t.Fatalf("distinct series scraped = %d, want %d", got, len(all))
	}
}
