package middleware

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/users"
)

const testOSSToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// stubTokens accepts exactly testOSSToken, like the real Verifier does for the on-disk secret.
type stubTokens struct{}

func (stubTokens) Verify(presented string) bool { return presented == testOSSToken }

// ossRequest builds a loopback request that carries the valid bearer and a loopback Host.
func ossRequest(path string) *http.Request {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.RemoteAddr = "127.0.0.1:12345"
	req.Host = "127.0.0.1:8080"
	req.Header.Set("Authorization", "Bearer "+testOSSToken)
	return req
}

type flakyUserMirror struct {
	mu       sync.Mutex
	calls    []string
	failNext int
}

func (m *flakyUserMirror) UpsertFromClaims(_ context.Context, userID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.calls = append(m.calls, userID)
	if m.failNext > 0 {
		m.failNext--
		return errors.New("temporary db outage")
	}
	return nil
}

func TestRequireOSSUserAuthenticatesLoopbackCallersWithTheLocalToken(t *testing.T) {
	t.Parallel()
	mirror := &flakyUserMirror{}
	authenticate := RequireOSSUser(mirror, stubTokens{})

	var captured AuthContext
	var clerkSubject string
	handler := authenticate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, ok := Auth(r)
		if !ok {
			t.Fatal("expected Auth context to be present")
		}
		subject, subjectOK := ClerkUserID(r)
		if !subjectOK {
			t.Fatal("expected ClerkUserID to resolve OSS user")
		}
		captured = auth
		clerkSubject = subject
		w.WriteHeader(http.StatusNoContent)
	}))

	for _, remote := range []string{"127.0.0.1:12345", "[::1]:12345", "[::ffff:127.0.0.1]:12345"} {
		for _, header := range []string{"Bearer " + testOSSToken, "bearer   " + testOSSToken + "  "} {
			rec := httptest.NewRecorder()
			req := ossRequest("/v1/usage")
			req.RemoteAddr = remote
			req.Header.Set("Authorization", header)
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusNoContent {
				t.Fatalf("remote=%q header=%q status=%d, want 204", remote, header, rec.Code)
			}
			if captured != (AuthContext{UserID: OSSUserID, SessionID: OSSSessionID}) {
				t.Fatalf("captured auth = %#v", captured)
			}
			if clerkSubject != OSSUserID {
				t.Fatalf("ClerkUserID = %q, want %q", clerkSubject, OSSUserID)
			}
		}
	}

	if len(mirror.calls) != 1 || mirror.calls[0] != OSSUserID {
		t.Fatalf("mirror calls = %#v, want single cached upsert for %q", mirror.calls, OSSUserID)
	}
}

func TestRequireOSSUserRetriesMirrorUpsertAfterTransientError(t *testing.T) {
	t.Parallel()
	mirror := &flakyUserMirror{failNext: 2}
	handler := RequireOSSUser(mirror, stubTokens{})(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if id, ok := ClerkUserID(r); !ok || id != OSSUserID {
			t.Fatalf("user = %q, %v", id, ok)
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	for i := range 4 {
		rec := httptest.NewRecorder()
		req := ossRequest("/v1/usage")
		handler.ServeHTTP(rec, req)
		want := http.StatusNoContent
		if i < 2 {
			want = http.StatusServiceUnavailable
		}
		if rec.Code != want {
			t.Fatalf("attempt %d status = %d, want %d", i, rec.Code, want)
		}
	}

	// Calls 1 and 2 failed; call 3 succeeded and cached; call 4 must skip DB upsert.
	if len(mirror.calls) != 3 {
		t.Fatalf("mirror calls = %d, want 3 (2 failures + 1 cached success)", len(mirror.calls))
	}
}

func TestRequireOSSUserRejectsUnexpectedCredentialsWithoutLeakingSecret(t *testing.T) {
	var logBuf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	var typedNilRepo *users.Repository
	handler := RequireOSSUser(typedNilRepo, stubTokens{})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))

	secret := "sk-super-secret-unexpected-token"
	for _, bad := range []string{"Bearer " + secret, "Basic dXNlcjpwYXNz", "Bearer", "", "Bearer oss-local-token"} {
		rec := httptest.NewRecorder()
		req := ossRequest("/v1/usage")
		req = req.WithContext(requestctx.WithID(req.Context(), "req_oss_reject"))
		if bad == "" {
			req.Header.Del("Authorization")
		} else {
			req.Header.Set("Authorization", bad)
		}
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("header=%q status=%d, want 401", bad, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), `"request_id":"req_oss_reject"`) {
			t.Fatalf("missing request_id in 401 body: %s", rec.Body.String())
		}
	}
	if strings.Contains(logBuf.String(), secret) || strings.Contains(logBuf.String(), "dXNlcjpwYXNz") {
		t.Fatalf("log leaked rejected credential: %s", logBuf.String())
	}
}

func TestRequireOSSUserRejectsNonLoopbackRemoteAddrWith403(t *testing.T) {
	t.Parallel()
	mirror := &flakyUserMirror{}
	handler := RequireOSSUser(mirror, stubTokens{})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Fatal("next handler must not execute for non-loopback caller")
	}))

	for _, remote := range []string{"192.168.1.50:9000", "192.0.2.1:1234", "10.0.0.8:443", "127.0.0.2:8080", "127.0.0.1:", "127.0.0.1", ""} {
		rec := httptest.NewRecorder()
		req := ossRequest("/v1/usage")
		req.RemoteAddr = remote
		req.Header.Set("X-Forwarded-For", "127.0.0.1")
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("remote=%q status=%d, want 403; body=%s", remote, rec.Code, rec.Body.String())
		}
		var parsed struct {
			Error struct {
				Code      string `json:"code"`
				Message   string `json:"message"`
				Retryable bool   `json:"retryable"`
			} `json:"error"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
			t.Fatalf("decode 403 body (%s): %v", rec.Body.String(), err)
		}
		if parsed.Error.Code != "forbidden" || parsed.Error.Message != "OSS mode accepts loopback requests only." || parsed.Error.Retryable {
			t.Fatalf("remote=%q 403 envelope = %+v", remote, parsed.Error)
		}
	}
	if len(mirror.calls) != 0 {
		t.Fatalf("non-loopback request triggered mirror upsert: %#v", mirror.calls)
	}
}

func TestRequireOSSUserRejectsDNSRebindingHostOnEveryProtectedRoute(t *testing.T) {
	t.Parallel()
	mirror := &flakyUserMirror{}
	handler := RequireOSSUser(mirror, stubTokens{})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Fatal("next handler must not execute for a rebound Host")
	}))
	routes := []string{"/v1/inference/chat", "/v1/media/images", "/v1/usage/summary", "/v1/voice/live", "/v1/dictation/live", "/v1/oss/providers"}
	hosts := []string{"evil.com", "evil.com:8080", "127.0.0.1.evil.com", "localhost.evil.com:8080", "", "127.0.0.1:0", "127.0.0.1:99999", "[::1", "localhost:abc"}
	for _, route := range routes {
		for _, host := range hosts {
			rec := httptest.NewRecorder()
			req := ossRequest(route)
			req.Host = host
			handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("route=%q host=%q status=%d, want 403", route, host, rec.Code)
			}
		}
	}
	if len(mirror.calls) != 0 {
		t.Fatalf("rebound request triggered mirror upsert: %#v", mirror.calls)
	}
}

func TestRequireOSSUserAcceptsEveryLoopbackHostSpelling(t *testing.T) {
	t.Parallel()
	handler := RequireOSSUser(nil, stubTokens{})(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, host := range []string{"localhost", "LOCALHOST:8080", "127.0.0.1", "127.0.0.1:8080", "[::1]", "[::1]:8080", "::1"} {
		rec := httptest.NewRecorder()
		req := ossRequest("/v1/usage")
		req.Host = host
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("host=%q status=%d, want 204", host, rec.Code)
		}
	}
}

func TestRequireOSSUserFailsClosedWithoutAVerifier(t *testing.T) {
	t.Parallel()
	handler := RequireOSSUser(nil, nil)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Fatal("next handler must not execute without a token verifier")
	}))
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, ossRequest("/v1/usage"))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d, want 401", rec.Code)
	}
}

func TestIsLoopbackOriginAllowsOnlyLocalWebviewsAndLoopbackPages(t *testing.T) {
	t.Parallel()
	allowed := []string{"tauri://localhost", "http://tauri.localhost", "http://localhost:5173", "http://127.0.0.1:1420", "http://[::1]:5173"}
	for _, origin := range allowed {
		if !IsLoopbackOrigin(origin) {
			t.Errorf("origin %q should be allowed", origin)
		}
	}
	denied := []string{"https://evil.com", "http://evil.com", "null", "", "https://localhost:5173", "http://localhost.evil.com", "tauri://evil.com", "http://user@localhost", "http://localhost/path", "file://"}
	for _, origin := range denied {
		if IsLoopbackOrigin(origin) {
			t.Errorf("origin %q should be refused", origin)
		}
	}
}
