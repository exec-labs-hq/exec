package http

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/metrics"
)

const metricsBatch = `{"v":1,"install_id":"0b0a3a4e-95c1-4c0a-8d3e-0d5f4f7d1b11","app_version":"1.0.0","os":"macos",` +
	`"samples":[{"n":"exec_app_launches_total","v":1}]}`

func metricsRouter(t *testing.T) (http.Handler, *metrics.Registry) {
	t.Helper()
	registry := metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	return NewRouter(Dependencies{
		Authenticate: testAuthentication, Metrics: registry,
		MetricsIngest: &handlers.MetricsIngest{Metrics: registry},
	}), registry
}

func exposition(t *testing.T, registry *metrics.Registry) string {
	t.Helper()
	recorder := httptest.NewRecorder()
	registry.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return recorder.Body.String()
}

func TestMetricIngestRouteRequiresAuthentication(t *testing.T) {
	router, registry := metricsRouter(t)
	request := httptest.NewRequest(http.MethodPost, "/v1/telemetry/metrics", strings.NewReader(metricsBatch))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", response.Code)
	}
	if strings.Contains(exposition(t, registry), "exec_app_launches_total") {
		t.Fatal("an unauthenticated batch was merged")
	}
}

func TestMetricIngestRouteMergesAndRequestsAreMeasuredByTemplate(t *testing.T) {
	router, registry := metricsRouter(t)
	request := httptest.NewRequest(http.MethodPost, "/v1/telemetry/metrics", strings.NewReader(metricsBatch))
	request.Header.Set("Content-Type", "application/json")
	authorizeTestRequest(request)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body)
	}
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/health", nil))
	text := exposition(t, registry)
	for _, line := range []string{
		`exec_app_launches_total 1`,
		`exec_api_http_requests_total{route="/v1/telemetry/metrics",status_class="2xx"} 1`,
		`exec_api_http_requests_total{route="/health",status_class="2xx"} 1`,
	} {
		if !strings.Contains(text, line+"\n") {
			t.Errorf("missing %q in:\n%s", line, text)
		}
	}
}

func TestPanicIsCountedAndStillAnswered(t *testing.T) {
	registry := metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	handler := requestID(recoverPanics(nil)(registry.HTTP(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("secret internal detail")
	}))))
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/panic", nil))
	if response.Code != http.StatusInternalServerError || strings.Contains(response.Body.String(), "secret") {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body)
	}
	if !strings.Contains(exposition(t, registry), "exec_api_panics_total 1\n") {
		t.Fatal("the recovered panic was not counted")
	}
}
