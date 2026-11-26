package observability

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/logging"
	"github.com/go-chi/chi/v5"
)

func TestHTTPCompletionCarriesScopeSetByInnerAuthentication(t *testing.T) {
	var output bytes.Buffer
	logger := logging.New(logging.Config{
		Service: "exec-api", Env: "test", Version: "1", Commit: "abc", Level: "debug", Output: &output,
	})
	directory := t.TempDir()
	recorder := New(Config{Directory: directory, Logger: logger, Build: Build{AppVersion: "test", CommitSHA: "test", Channel: "service"}})
	router := chi.NewRouter()
	router.Use(recorder.HTTP)
	router.Use(func(next http.Handler) http.Handler {
		// Mirrors authentication: it derives a new request context inside HTTP.
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(WithScope(r.Context(), "user_123", "org_123")))
		})
	})
	router.Get("/v1/usage", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	req := httptest.NewRequest(http.MethodGet, "/v1/usage", nil)
	req.Header.Set("traceparent", "00-0123456789abcdef0123456789abcdef-0011223344556677-01")
	req.Header.Set("X-Request-Id", "req_123")
	router.ServeHTTP(httptest.NewRecorder(), req)
	recorder.Close()

	var completed string
	for _, line := range persistedLines(t, directory) {
		if strings.Contains(line, `"request.completed"`) {
			completed = line
		}
	}
	if !strings.Contains(completed, `"user_id":"user_123"`) || !strings.Contains(completed, `"organization_id":"org_123"`) {
		t.Fatalf("completion event lost the authenticated scope: %s", completed)
	}
	appLog := output.String()
	for _, want := range []string{
		`"msg":"http request completed"`,
		`"request_id":"req_123"`,
		`"trace_id":"0123456789abcdef0123456789abcdef"`,
		`"user_id":"user_123"`,
		`"organization_id":"org_123"`,
	} {
		if !strings.Contains(appLog, want) {
			t.Fatalf("http completion log missing %s: %s", want, appLog)
		}
	}
}

type hijackableRecorder struct {
	*httptest.ResponseRecorder
}

func (h hijackableRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return nil, nil, nil
}

func TestHTTPHijackWithoutWriteHeaderRecordsSwitchingProtocols(t *testing.T) {
	var output bytes.Buffer
	logger := logging.New(logging.Config{
		Service: "exec-api", Env: "test", Version: "1", Commit: "abc", Level: "debug", Output: &output,
	})
	recorder := New(Config{Directory: t.TempDir(), Logger: logger})
	router := chi.NewRouter()
	router.Use(recorder.HTTP)
	router.Get("/v1/voice/live", func(w http.ResponseWriter, _ *http.Request) {
		hijacker, ok := w.(http.Hijacker)
		if !ok {
			t.Fatal("responseWriter does not implement http.Hijacker")
		}
		_, _, _ = hijacker.Hijack()
	})
	router.ServeHTTP(hijackableRecorder{httptest.NewRecorder()}, httptest.NewRequest(http.MethodGet, "/v1/voice/live", nil))
	recorder.Close()
	if !strings.Contains(output.String(), `"status":101`) {
		t.Fatalf("hijacked connection did not record status 101: %s", output.String())
	}
}

func TestCompletionLevelByStatus(t *testing.T) {
	cases := []struct {
		route  string
		status int
		want   slog.Level
	}{
		{"/v1/usage", 200, slog.LevelInfo},
		{"/v1/usage", 404, slog.LevelWarn},
		{"/v1/usage", 503, slog.LevelError},
		{"/health", 200, slog.LevelDebug},
		{"/health", 500, slog.LevelError},
	}
	for _, c := range cases {
		if got := completionLevel(c.route, c.status); got != c.want {
			t.Errorf("completionLevel(%s,%d) = %v, want %v", c.route, c.status, got, c.want)
		}
	}
}

type failingHijacker struct{ *httptest.ResponseRecorder }

func (failingHijacker) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return nil, nil, errors.New("hijack refused")
}

func TestResponseWriterKeepsFirstFinalStatusAndIgnoresFailedHijack(t *testing.T) {
	w := &responseWriter{ResponseWriter: httptest.NewRecorder(), status: http.StatusOK}
	w.WriteHeader(http.StatusEarlyHints)
	w.WriteHeader(http.StatusAccepted)
	w.WriteHeader(http.StatusInternalServerError)
	if w.status != http.StatusAccepted {
		t.Fatalf("status = %d, want first final 202", w.status)
	}
	failed := &responseWriter{ResponseWriter: failingHijacker{httptest.NewRecorder()}, status: http.StatusOK}
	if _, _, err := failed.Hijack(); err == nil || failed.status != http.StatusOK || failed.wroteHeader {
		t.Fatalf("failed hijack recorded status %d", failed.status)
	}
	flushed := &responseWriter{ResponseWriter: httptest.NewRecorder(), status: http.StatusOK}
	flushed.Flush()
	flushed.WriteHeader(http.StatusInternalServerError)
	if flushed.status != http.StatusOK {
		t.Fatalf("flush committed status 200, recorded %d", flushed.status)
	}
}

func TestParseTraceparentRejectsMalformedHeadersWithoutAllocating(t *testing.T) {
	valid := "00-0123456789abcdef0123456789abcdef-0011223344556677-01"
	if id, span, ok := ParseTraceparent(valid); !ok || id != valid[3:35] || span != valid[36:52] {
		t.Fatalf("valid header rejected")
	}
	huge := strings.Repeat("-", 8<<10)
	for _, bad := range []string{huge, valid + "-extra", "ff" + valid[2:], strings.ToUpper(valid), "00-" + strings.Repeat("0", 32) + valid[35:]} {
		if _, _, ok := ParseTraceparent(bad); ok {
			t.Fatalf("accepted %.20q", bad)
		}
	}
	if allocs := testing.AllocsPerRun(20, func() { _, _, _ = ParseTraceparent(huge) }); allocs != 0 {
		t.Fatalf("malformed header allocated %v times", allocs)
	}
}

type stalledWriter struct{ release chan struct{} }

func (w stalledWriter) Write(p []byte) (int, error) { <-w.release; return len(p), nil }

func TestStalledLogSinkDoesNotBlockRequestsAndQueueStaysBounded(t *testing.T) {
	sink := stalledWriter{release: make(chan struct{})}
	logger := logging.New(logging.Config{Service: "s", Env: "test", Level: "debug", Output: sink})
	recorder := New(Config{Directory: t.TempDir(), Logger: logger})
	done := make(chan struct{})
	go func() {
		for range appLogCapacity * 3 {
			recorder.logCompletion(context.Background(), "/v1/usage", http.MethodGet, 200, 0)
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("completion logging blocked on a stalled sink")
	}
	if len(recorder.appLogs) > appLogCapacity || recorder.droppedLogs.Load() == 0 {
		t.Fatalf("queued=%d dropped=%d", len(recorder.appLogs), recorder.droppedLogs.Load())
	}
	close(sink.release)
	recorder.Close()
}

func TestCorrelationReusesIngressTraceAndStandaloneStillParses(t *testing.T) {
	valid := "00-0123456789abcdef0123456789abcdef-0011223344556677-01"
	ingress := requestctx.WithTrace(context.Background(), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb")
	if got := correlation(ingress, "req_1", valid); got.TraceID != strings.Repeat("a", 32) || got.ParentSpanID != strings.Repeat("b", 16) {
		t.Fatalf("checked ctx was re-parsed: %+v", got)
	}
	rejected := requestctx.WithTrace(context.Background(), "", "")
	if got := correlation(rejected, "req_1", valid); got.TraceID != "" {
		t.Fatalf("header re-parsed after ingress rejected it: %+v", got)
	}
	if got := correlation(context.Background(), "req_1", valid); got.TraceID != valid[3:35] || got.ParentSpanID != valid[36:52] {
		t.Fatalf("standalone caller lost correlation: %+v", got)
	}
}
