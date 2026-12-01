package ossruntime_test

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/ossruntime"
)

func newHardeningHarness(t *testing.T) (*ossTestHarness, *httptest.Server) {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		_, _, _ = conn.Read(r.Context())
	}))
	t.Cleanup(upstream.Close)
	h := newOSSTestHarness(t, upstream.URL)
	if rec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", `{"gemini_api_key":"gem-key-v1","openrouter_api_key":"or-key-v1"}`); rec.Code != http.StatusOK {
		t.Fatalf("seed PUT = %d: %s", rec.Code, rec.Body.String())
	}
	srv := httptest.NewServer(h.router)
	t.Cleanup(srv.Close)
	return h, srv
}

func TestRebindingHostIsRefusedOnEveryRouteIncludingProviders(t *testing.T) {
	t.Parallel()
	h, _ := newHardeningHarness(t)
	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/v1/inference/chat"},
		{http.MethodGet, "/v1/inference/models"},
		{http.MethodPost, "/v1/media/images"},
		{http.MethodGet, "/v1/voice/live"},
		{http.MethodGet, "/v1/dictation/live"},
		{http.MethodPost, "/v1/voice/preview"},
		{http.MethodGet, "/v1/oss/providers"},
		{http.MethodPut, "/v1/oss/providers"},
	} {
		req := httptest.NewRequest(tc.method, "http://127.0.0.1:8080"+tc.path, strings.NewReader(`{}`))
		req.RemoteAddr = "127.0.0.1:50001"
		req.Host = "evil.com:8080"
		req.Header.Set("Authorization", "Bearer "+testToken)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.router.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Errorf("%s %s with Host evil.com = %d, want 403", tc.method, tc.path, rec.Code)
		}
	}
}

func TestMissingWrongAndPublicTokensAreRefused(t *testing.T) {
	t.Parallel()
	h, _ := newHardeningHarness(t)
	for _, header := range []string{"", "Bearer oss-local-token", "Bearer " + strings.Repeat("0", 64)} {
		for _, path := range []string{"/v1/inference/models", "/v1/media/models", "/v1/oss/providers"} {
			req := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080"+path, nil)
			req.RemoteAddr = "127.0.0.1:50001"
			if header != "" {
				req.Header.Set("Authorization", header)
			}
			rec := httptest.NewRecorder()
			h.router.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnauthorized {
				t.Errorf("GET %s with %q = %d, want 401", path, header, rec.Code)
			}
		}
	}
}

func TestWebSocketFromAForeignOriginIsRefusedAndLocalOriginsConnect(t *testing.T) {
	t.Parallel()
	_, srv := newHardeningHarness(t)
	auth := http.Header{"Authorization": {"Bearer " + testToken}}
	for _, path := range []string{"/v1/voice/live", "/v1/dictation/live"} {
		for _, origin := range []string{"https://evil.com", "http://localhost.evil.com", "null"} {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			header := auth.Clone()
			header.Set("Origin", origin)
			conn, resp, err := websocket.Dial(ctx, srv.URL+path, &websocket.DialOptions{HTTPHeader: header})
			cancel()
			if err == nil {
				_ = conn.CloseNow()
				t.Fatalf("%s from Origin %q must be refused", path, origin)
			}
			if resp == nil || resp.StatusCode != http.StatusForbidden {
				t.Fatalf("%s from Origin %q = %v, want 403", path, origin, resp)
			}
		}
	}
	for _, origin := range []string{"tauri://localhost", "http://tauri.localhost", "http://localhost:5173", "http://127.0.0.1:1420", ""} {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		header := auth.Clone()
		if origin != "" {
			header.Set("Origin", origin)
		}
		conn, _, err := websocket.Dial(ctx, srv.URL+"/v1/dictation/live", &websocket.DialOptions{HTTPHeader: header})
		cancel()
		if err != nil {
			t.Fatalf("local Origin %q must connect: %v", origin, err)
		}
		_ = conn.CloseNow()
	}
}

func TestLiveSessionEndsWhenTheGeminiKeyIsRemovedOrRotated(t *testing.T) {
	t.Parallel()
	for name, body := range map[string]string{
		"removed": `{"gemini_api_key":"","openrouter_api_key":"or-key-v1"}`,
		"rotated": `{"gemini_api_key":"gem-key-v2","openrouter_api_key":"or-key-v1"}`,
	} {
		t.Run(name, func(t *testing.T) {
			h, srv := newHardeningHarness(t)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			conn, _, err := websocket.Dial(ctx, srv.URL+"/v1/dictation/live", &websocket.DialOptions{
				HTTPHeader: http.Header{"Authorization": {"Bearer " + testToken}},
			})
			if err != nil {
				t.Fatal(err)
			}
			defer conn.CloseNow()

			if rec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", body); rec.Code != http.StatusOK {
				t.Fatalf("PUT = %d: %s", rec.Code, rec.Body.String())
			}
			if _, _, err := conn.Read(ctx); err == nil || ctx.Err() != nil {
				t.Fatalf("the session must be closed by the server after the key changes; err=%v ctxErr=%v", err, ctx.Err())
			}
		})
	}
}

func TestSessionSurvivesAnUnrelatedOpenRouterRotation(t *testing.T) {
	t.Parallel()
	h, srv := newHardeningHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), 600*time.Millisecond)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, srv.URL+"/v1/dictation/live", &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + testToken}},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	if rec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", `{"gemini_api_key":"gem-key-v1","openrouter_api_key":"or-key-v2"}`); rec.Code != http.StatusOK {
		t.Fatalf("PUT = %d", rec.Code)
	}
	if _, _, err := conn.Read(ctx); err == nil || ctx.Err() == nil {
		t.Fatalf("an unchanged Gemini key must keep the session open until our own deadline; err=%v", err)
	}
}

func writeProviders(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "oss-providers.json")
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestStartupProvidersFileClearedOverridesEveryEnvironmentAlias(t *testing.T) {
	t.Parallel()
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	path := writeProviders(t, `{"version":1,"gemini":{"state":"cleared"},"openrouter":{"state":"cleared"}}`)
	gem, or := ossruntime.ApplyProvidersFile(path, "env-gemini-from-any-alias", "env-openrouter", quiet)
	if gem != "" || or != "" {
		t.Fatalf("cleared providers must stay unconfigured, got gemini=%q openrouter=%q", gem, or)
	}
}

func TestStartupProvidersFileSavedOverridesEnvAndAbsentKeepsEnv(t *testing.T) {
	t.Parallel()
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	path := writeProviders(t, `{"version":1,"gemini":{"state":"set","api_key":"  saved-gem  "}}`)
	gem, or := ossruntime.ApplyProvidersFile(path, "env-gem", "env-or", quiet)
	if gem != "saved-gem" || or != "env-or" {
		t.Fatalf("gemini=%q openrouter=%q, want saved-gem and env-or", gem, or)
	}
}

func TestStartupProvidersFileMalformedEntryDoesNotAffectItsSibling(t *testing.T) {
	t.Parallel()
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	path := writeProviders(t, `{"gemini":{"state":"set","api_key":"bad\nkey"},"openrouter":{"state":"cleared"}}`)
	gem, or := ossruntime.ApplyProvidersFile(path, "env-gem", "env-or", quiet)
	if gem != "env-gem" {
		t.Fatalf("a malformed entry falls back to env for that provider only, got %q", gem)
	}
	if or != "" {
		t.Fatalf("the valid sibling's cleared state must hold, got %q", or)
	}
}

func TestStartupProvidersFileMissingCorruptOrSymlinkedLeavesEnvUntouched(t *testing.T) {
	t.Parallel()
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	dir := t.TempDir()
	cases := map[string]string{
		"missing": filepath.Join(dir, "absent.json"),
		"corrupt": writeProviders(t, `{not json`),
	}
	target := writeProviders(t, `{"gemini":{"state":"cleared"}}`)
	link := filepath.Join(dir, "link.json")
	if err := os.Symlink(target, link); err == nil {
		cases["symlink"] = link
	}
	for name, path := range cases {
		gem, or := ossruntime.ApplyProvidersFile(path, "env-gem", "env-or", quiet)
		if gem != "env-gem" || or != "env-or" {
			t.Errorf("%s: gemini=%q openrouter=%q, want env values untouched", name, gem, or)
		}
	}
}
