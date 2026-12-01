package ossruntime_test

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/config"
	apihttp "github.com/exec/api/internal/http"
	"github.com/exec/api/internal/ossruntime"
)

func TestOSSProvidersLoopbackEnforcementValidationAndZeroSecretLogging(t *testing.T) {
	var logBuf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	cfg := config.Load()
	cfg.Inference.GeminiAPIKey = ""
	cfg.Inference.Gateway.OpenRouter.APIKey = ""
	rt, err := ossruntime.New(ossruntime.Config{Inference: cfg.Inference, Tokens: testVerifier{}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { rt.Shutdown(0) })

	router := apihttp.NewRouter(apihttp.Dependencies{
		OSSProviders: rt.Providers(),
	})

	// 1. Non-loopback RemoteAddr must be refused with 403 even with spoofed X-Forwarded-For.
	for _, remote := range []string{"192.168.1.44:50000", "10.0.0.9:8080", "203.0.113.5:443", "127.0.0.2:9000", "127.0.0.1", ""} {
		for _, method := range []string{http.MethodGet, http.MethodPut} {
			req := httptest.NewRequest(method, "/v1/oss/providers", strings.NewReader(`{"gemini_api_key":"AIzaSecretNonLoop","openrouter_api_key":"sk-or-SecretNonLoop"}`))
			req.RemoteAddr = remote
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("X-Forwarded-For", "127.0.0.1")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s remote=%q status=%d, want 403; body=%s", method, remote, rec.Code, rec.Body.String())
			}
		}
	}

	// 2. IPv4 and IPv6 loopback succeed and return exact status booleans.
	gemSecret := "AIzaSySuperSecretGeminiKey9988"
	orSecret := "sk-or-v1-SuperSecretOpenRouterKey7766"
	for _, loopback := range []string{"127.0.0.1:43210", "[::1]:43210", "[::ffff:127.0.0.1]:43210"} {
		putReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:8080/v1/oss/providers",
			strings.NewReader(`{"gemini_api_key":"`+gemSecret+`","openrouter_api_key":"`+orSecret+`"}`))
		putReq.RemoteAddr = loopback
		putReq.Header.Set("Authorization", "Bearer "+testToken)
		putReq.Header.Set("Content-Type", "application/json")
		putRec := httptest.NewRecorder()
		router.ServeHTTP(putRec, putReq)
		if putRec.Code != http.StatusOK {
			t.Fatalf("PUT loopback=%q status=%d: %s", loopback, putRec.Code, putRec.Body.String())
		}
		var status ossruntime.ProvidersStatus
		if err := json.Unmarshal(putRec.Body.Bytes(), &status); err != nil {
			t.Fatal(err)
		}
		if !status.OSSMode || !status.GeminiConfigured || !status.OpenRouterConfigured {
			t.Fatalf("status = %+v, want all true", status)
		}

		for _, validHost := range []string{"localhost:8080", "127.0.0.1:8080", "[::1]:8080", "localhost", "127.0.0.1", "[::1]", "::1"} {
			getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/v1/oss/providers", nil)
			getReq.RemoteAddr = loopback
			getReq.Host = validHost
			getReq.Header.Set("Authorization", "Bearer "+testToken)
			getRec := httptest.NewRecorder()
			router.ServeHTTP(getRec, getReq)
			if getRec.Code != http.StatusOK {
				t.Fatalf("GET loopback=%q host=%q status=%d", loopback, validHost, getRec.Code)
			}
		}
	}

	// 2b. DNS-rebinding Host headers and missing/wrong PUT bearer tokens are refused.
	for _, evilHost := range []string{"evil.com:8080", "evil.com", "localhost.evil.com:8080", "192.168.1.50:8080"} {
		for _, method := range []string{http.MethodGet, http.MethodPut} {
			req := httptest.NewRequest(method, "http://127.0.0.1:8080/v1/oss/providers", strings.NewReader(`{"gemini_api_key":"","openrouter_api_key":""}`))
			req.RemoteAddr = "127.0.0.1:50001"
			req.Host = evilHost
			req.Header.Set("Authorization", "Bearer "+testToken)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("%s host=%q status=%d, want 403", method, evilHost, rec.Code)
			}
		}
	}
	for _, badAuth := range []string{"", "Bearer wrong-secret-token", "Basic dXNlcjpwYXNz", "Bearer oss-local-token"} {
		getReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/v1/oss/providers", nil)
		getReq.RemoteAddr = "127.0.0.1:50001"
		if badAuth != "" {
			getReq.Header.Set("Authorization", badAuth)
		}
		getRec := httptest.NewRecorder()
		router.ServeHTTP(getRec, getReq)
		if getRec.Code != http.StatusUnauthorized {
			t.Fatalf("GET auth=%q status=%d, want 401", badAuth, getRec.Code)
		}
		req := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:8080/v1/oss/providers", strings.NewReader(`{"gemini_api_key":"","openrouter_api_key":""}`))
		req.RemoteAddr = "127.0.0.1:50001"
		if badAuth != "" {
			req.Header.Set("Authorization", badAuth)
		}
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("PUT auth=%q status=%d, want 401", badAuth, rec.Code)
		}
	}

	// 3. Reject control characters and oversized keys (>512) with 400 invalid_api_key.
	badControlSecret := "sk-or-bad-secret\\nwith-newline"
	for _, body := range []string{
		`{"gemini_api_key":"` + badControlSecret + `","openrouter_api_key":""}`,
		`{"gemini_api_key":"","openrouter_api_key":"sk-or-cr\rkey"}`,
		`{"gemini_api_key":"sk-null\u0000key","openrouter_api_key":""}`,
		`{"gemini_api_key":"` + strings.Repeat("a", 513) + `","openrouter_api_key":""}`,
	} {
		req := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:8080/v1/oss/providers", strings.NewReader(body))
		req.RemoteAddr = "127.0.0.1:50001"
		req.Header.Set("Authorization", "Bearer "+testToken)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"invalid_api_key"`) {
			t.Fatalf("bad key status=%d body=%s, want 400 invalid_api_key", rec.Code, rec.Body.String())
		}
	}

	// 4. Reject payloads exceeding 8 KiB with 413 request_too_large.
	hugeReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:8080/v1/oss/providers",
		strings.NewReader(`{"gemini_api_key":"`+strings.Repeat("x", 9000)+`"}`))
	hugeReq.RemoteAddr = "127.0.0.1:50001"
	hugeReq.Header.Set("Authorization", "Bearer "+testToken)
	hugeReq.Header.Set("Content-Type", "application/json")
	hugeRec := httptest.NewRecorder()
	router.ServeHTTP(hugeRec, hugeReq)
	if hugeRec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body status=%d, want 413", hugeRec.Code)
	}

	// 5. Verify structured log fields and zero secret leakage across all log lines.
	logs := logBuf.String()
	for _, required := range []string{"oss providers updated", "gemini_configured=true", "openrouter_configured=true", "non_loopback", "non_loopback_host", "unauthorized", "invalid_api_key"} {
		if !strings.Contains(logs, required) {
			t.Fatalf("expected log fragment %q in logs:\n%s", required, logs)
		}
	}
	for _, secret := range []string{gemSecret, orSecret, "AIzaSecretNonLoop", "sk-or-SecretNonLoop", "sk-or-bad-secret", "wrong-secret-token"} {
		if strings.Contains(logs, secret) {
			t.Fatalf("log leaked secret %q:\n%s", secret, logs)
		}
	}
}

func TestCommercialRouterDoesNotMountOSSProvidersRoute(t *testing.T) {
	t.Parallel()
	router := apihttp.NewRouter(apihttp.Dependencies{})
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		req := httptest.NewRequest(method, "/v1/oss/providers", nil)
		req.RemoteAddr = "127.0.0.1:50000"
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("commercial router %s /v1/oss/providers status=%d, want 404", method, rec.Code)
		}
	}
}
