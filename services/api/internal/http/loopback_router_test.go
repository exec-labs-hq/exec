package http

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	nethttp "net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/orchestration"
	"github.com/exec/api/internal/runners"
)

type stubVoiceLive struct{}

func (stubVoiceLive) Connect(w nethttp.ResponseWriter, _ *nethttp.Request) {
	w.WriteHeader(nethttp.StatusNoContent)
}

type stubDictation struct{}

func (stubDictation) Connect(w nethttp.ResponseWriter, _ *nethttp.Request) {
	w.WriteHeader(nethttp.StatusNoContent)
}

type stubVoicePreview struct{}

func (stubVoicePreview) Preview(w nethttp.ResponseWriter, _ *nethttp.Request) {
	w.WriteHeader(nethttp.StatusNoContent)
}

type stubOSSProviders struct{}

func (stubOSSProviders) Get(w nethttp.ResponseWriter, _ *nethttp.Request) {
	w.WriteHeader(nethttp.StatusOK)
}

func (stubOSSProviders) Put(w nethttp.ResponseWriter, _ *nethttp.Request) {
	w.WriteHeader(nethttp.StatusOK)
}

type stubOSSTokens struct{}

func (stubOSSTokens) Verify(presented string) bool {
	return presented == "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
}

func newLoopbackRouterForTest(loopbackOnly bool) nethttp.Handler {
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	runnerSvc := runners.NewService(nil, quiet)
	return NewRouter(Dependencies{
		LoopbackOnly:  loopbackOnly,
		Authenticate:  authmw.RequireOSSUser(nil, stubOSSTokens{}),
		Orchestration: &handlers.Orchestration{Service: orchestration.NewService(nil)},
		Runners:       runners.NewHandler(runnerSvc, nil),
		OSSProviders:  stubOSSProviders{},
		VoiceLive:     stubVoiceLive{},
		Dictation:     stubDictation{},
		VoicePreview:  stubVoicePreview{},
	})
}

func TestLoopbackOnlyRouterRefusesNonLoopbackAndRebindingAcrossEverySurface(t *testing.T) {
	var logBuf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	router := newLoopbackRouterForTest(true)
	routes := []struct {
		method string
		path   string
	}{
		{nethttp.MethodGet, "/health"},
		{nethttp.MethodGet, "/auth/continue"},
		{nethttp.MethodGet, "/auth/complete"},
		{nethttp.MethodPost, "/v1/runner/challenges"},
		{nethttp.MethodPost, "/v1/runner/claim"},
		{nethttp.MethodPost, "/v1/runner/renew"},
		{nethttp.MethodGet, "/v1/runner/status"},
		{nethttp.MethodGet, "/v1/oss/providers"},
		{nethttp.MethodPut, "/v1/oss/providers"},
		{nethttp.MethodGet, "/v1/orchestration/settings"},
		{nethttp.MethodDelete, "/v1/orchestration/builtin-role-routes/builtin_reviewer"},
		{nethttp.MethodGet, "/v1/voice/live"},
		{nethttp.MethodPost, "/v1/voice/preview"},
		{nethttp.MethodGet, "/v1/dictation/live"},
	}

	for _, rt := range routes {
		for _, badRemote := range []string{"192.168.1.25:50000", "10.0.0.4:8080", "127.0.0.2:8080", ""} {
			req := httptest.NewRequest(rt.method, "http://127.0.0.1:8080"+rt.path, nil)
			req.RemoteAddr = badRemote
			req.Host = "127.0.0.1:8080"
			req.Header.Set("X-Forwarded-For", "127.0.0.1")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			assertLoopbackForbidden(t, rt.method, rt.path, rec)
		}
		for _, badHost := range []string{"evil.com", "evil.com:8080", "127.0.0.1.evil.com", "localhost.attacker.test", ""} {
			req := httptest.NewRequest(rt.method, "http://127.0.0.1:8080"+rt.path, nil)
			req.RemoteAddr = "127.0.0.1:51234"
			req.Host = badHost
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			assertLoopbackForbidden(t, rt.method, rt.path, rec)
		}
	}

	logs := logBuf.String()
	if !strings.Contains(logs, "reason=non_loopback") || !strings.Contains(logs, "reason=non_loopback_host") {
		t.Fatalf("expected structured loopback warn reasons in logs, got:\n%s", logs)
	}

	// Valid loopback caller reaches /health and /auth/continue normally over real loopback TCP.
	srv := httptest.NewServer(router)
	defer srv.Close()
	for _, path := range []string{"/health", "/auth/continue"} {
		resp, err := srv.Client().Get(srv.URL + path)
		if err != nil {
			t.Fatalf("loopback GET %s error: %v", path, err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != nethttp.StatusOK {
			t.Fatalf("loopback GET %s status=%d, want 200", path, resp.StatusCode)
		}
	}
}

func TestCommercialRouterPreservesNonLoopbackAccess(t *testing.T) {
	t.Parallel()
	router := newLoopbackRouterForTest(false)
	req := httptest.NewRequest(nethttp.MethodGet, "https://api.exec.com/health", nil)
	req.RemoteAddr = "203.0.113.10:443"
	req.Host = "api.exec.com"
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != nethttp.StatusOK {
		t.Fatalf("commercial GET /health status=%d, want 200", rec.Code)
	}

	srv := httptest.NewServer(router)
	defer srv.Close()
	compReq, err := nethttp.NewRequest(nethttp.MethodGet, srv.URL+"/auth/continue", nil)
	if err != nil {
		t.Fatal(err)
	}
	compReq.Host = "api.exec.com"
	resp, err := srv.Client().Do(compReq)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != nethttp.StatusOK {
		t.Fatalf("commercial GET /auth/continue status=%d, want 200", resp.StatusCode)
	}
}

func TestOrchestrationBuiltinDeleteAndReadOnlyCapabilityValidationOverHTTP(t *testing.T) {
	t.Parallel()
	router := NewRouter(Dependencies{
		Authenticate:  testAuthentication,
		Orchestration: &handlers.Orchestration{Service: orchestration.NewService(nil)},
	})

	// Unauthenticated DELETE is 401.
	unauth := httptest.NewRequest(nethttp.MethodDelete, "/v1/orchestration/builtin-role-routes/builtin_reviewer", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, unauth)
	if rec.Code != nethttp.StatusUnauthorized {
		t.Fatalf("unauth DELETE status=%d, want 401", rec.Code)
	}

	// Non-builtin role_id on DELETE returns 400 invalid_request.
	for _, badRole := range []string{"builtin_unknown", "role_custom", "reviewer"} {
		req := httptest.NewRequest(nethttp.MethodDelete, "/v1/orchestration/builtin-role-routes/"+badRole, nil)
		authorizeTestRequest(req)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != nethttp.StatusBadRequest || !strings.Contains(rec.Body.String(), `"invalid_request"`) {
			t.Fatalf("DELETE %s status=%d body=%s, want 400 invalid_request", badRole, rec.Code, rec.Body.String())
		}
	}

	// Read-only built-in routes and custom read_only roles reject non-enforcing agents and terminal mode.
	for _, roleID := range []string{"builtin_reviewer", "builtin_investigator", "builtin_analyst"} {
		for _, body := range []string{
			`{"candidates":[{"interfaceMode":"managed","harnessId":"opencode"}]}`,
			`{"candidates":[{"interfaceMode":"terminal","harnessId":"codex"}]}`,
		} {
			req := httptest.NewRequest(nethttp.MethodPut, "/v1/orchestration/builtin-role-routes/"+roleID, strings.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			authorizeTestRequest(req)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != nethttp.StatusBadRequest || !strings.Contains(rec.Body.String(), "enforce read-only access") {
				t.Fatalf("PUT %s %s status=%d body=%s, want 400", roleID, body, rec.Code, rec.Body.String())
			}
		}
	}
	customReq := httptest.NewRequest(nethttp.MethodPost, "/v1/orchestration/roles",
		strings.NewReader(`{"name":"Audit","summary":"","instructions":"","mutationCapability":"read_only","candidates":[{"interfaceMode":"managed","harnessId":"cursor"}]}`))
	customReq.Header.Set("Content-Type", "application/json")
	authorizeTestRequest(customReq)
	customRec := httptest.NewRecorder()
	router.ServeHTTP(customRec, customReq)
	if customRec.Code != nethttp.StatusBadRequest || !strings.Contains(customRec.Body.String(), "enforce read-only access") {
		t.Fatalf("POST custom read_only cursor status=%d body=%s, want 400", customRec.Code, customRec.Body.String())
	}
}

func assertLoopbackForbidden(t *testing.T, method, path string, rec *httptest.ResponseRecorder) {
	t.Helper()
	if rec.Code != nethttp.StatusForbidden {
		t.Fatalf("%s %s status=%d, want 403; body=%s", method, path, rec.Code, rec.Body.String())
	}
	var env struct {
		Error struct {
			Code      string `json:"code"`
			Retryable bool   `json:"retryable"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("%s %s invalid 403 JSON (%s): %v", method, path, rec.Body.String(), err)
	}
	if env.Error.Code != "forbidden" || env.Error.Retryable {
		t.Fatalf("%s %s 403 error = %+v", method, path, env.Error)
	}
}
