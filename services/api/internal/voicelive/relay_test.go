package voicelive

import (
	"bytes"
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type stubAdapter struct {
	called atomic.Int32
}

func (a *stubAdapter) ServeSession(ctx context.Context, _ *Relay, client *websocket.Conn, _ string, _ time.Time) {
	a.called.Add(1)
	_ = client.Write(ctx, websocket.MessageText, marshal(map[string]any{"type": "session.started"}))
	_ = client.Write(ctx, websocket.MessageText, marshal(map[string]any{
		"type": "session.closed", "reason": "done", "usage": map[string]any{"seconds": 0},
	}))
	_ = client.Close(websocket.StatusNormalClosure, "")
}

func TestRelayDelegatesSessionExecutionToConfiguredAdapter(t *testing.T) {
	adapter := &stubAdapter{}
	g := newGemini(t)
	conn, ctx := dial(t, relayFor(t, &fakeUpstream{server: g.server}, func(c *Config) {
		c.Adapter = adapter
	}))
	if frame := read(t, conn, ctx); frame["type"] != "session.started" {
		t.Fatalf("frame = %v", frame)
	}
	if closed := read(t, conn, ctx); closed["type"] != "session.closed" {
		t.Fatalf("closed = %v", closed)
	}
	if adapter.called.Load() != 1 || g.connections() != 0 {
		t.Fatalf("adapter called=%d gemini connections=%d", adapter.called.Load(), g.connections())
	}
}

func TestRelayRejectsNonGeminiProvidersAndModels(t *testing.T) {
	for _, provider := range []string{"openai", "gpt", "unknown"} {
		if _, err := New(Config{APIKey: "k", Provider: provider}); err == nil {
			t.Fatalf("provider %q must be rejected", provider)
		}
	}
	if _, err := New(Config{APIKey: "k", Model: "gpt-realtime"}); err == nil {
		t.Fatal("legacy gpt-realtime model must be rejected")
	}
}

func TestBadStartsAreRefusedBeforeAnythingGoesUpstream(t *testing.T) {
	cases := map[string]string{
		"not json":          `nope`,
		"wrong first event": `{"type":"session.close"}`,
		"legacy gpt model":  `{"type":"session.start","session":{"model":"gpt-live-1"}}`,
		"other model":       `{"type":"session.start","session":{"model":"gpt-realtime"}}`,
		"unknown voice":     `{"type":"session.start","session":{"audio":{"output":{"voice":"ash"}}}}`,
		"huge instructions": `{"type":"session.start","session":{"instructions":"` + strings.Repeat("x", 20<<10) + `"}}`,
	}
	for name, start := range cases {
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := dial(t, relayFor(t, &fakeUpstream{server: g.server}, nil))
			send(t, conn, ctx, start)
			frame := read(t, conn, ctx)
			if frame["type"] != "error" || frame["error"].(map[string]any)["code"] != "invalid_start" {
				t.Fatalf("frame = %v", frame)
			}
			time.Sleep(30 * time.Millisecond)
			if g.connections() != 0 {
				t.Fatalf("a refused start reached upstream (%d connections)", g.connections())
			}
		})
	}
}

func TestOnlyPermittedEventsAreAcceptedAndIdleSessionsClose(t *testing.T) {
	g := newGemini(t)
	conn, ctx := dial(t, relayFor(t, &fakeUpstream{server: g.server}, func(c *Config) {
		c.IdleTimeout = 120 * time.Millisecond
	}))
	send(t, conn, ctx, `{"type":"session.start","session":{"model":"gemini-3.8-live","audio":{"output":{"voice":"Puck"}}}}`)
	g.waitFor(1)
	g.push(`{"setupComplete":{}}`)
	if frame := read(t, conn, ctx); frame["type"] != "session.started" {
		t.Fatalf("frame = %v", frame)
	}

	send(t, conn, ctx, `{"type":"session.update","session":{"tools":[]}}`)
	if frame := read(t, conn, ctx); frame["error"].(map[string]any)["code"] != "unsupported_event" {
		t.Fatalf("frame = %v", frame)
	}

	closed := read(t, conn, ctx)
	if closed["type"] != "session.closed" || closed["reason"] != "idle" {
		t.Fatalf("closed = %v", closed)
	}
}

func TestRelayOpenAndUpgradeFailuresLogClassifiedReasonCodesWithoutRawErrors(t *testing.T) {
	var logBuf lockedBuffer
	logger := slog.New(slog.NewTextHandler(&logBuf, nil))
	g := newGemini(t)
	g.server.Close()

	relay, err := New(Config{
		APIKey:      "gemini-secret-api-key",
		UpstreamURL: "ws://127.0.0.1:1/ws?secret=gemini-url-secret",
		Logger:      logger,
	})
	if err != nil {
		t.Fatal(err)
	}

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/v1/voice/live", nil)
	relay.Serve(rec, req, "user_1")
	if !strings.Contains(logBuf.String(), "reason=client_read_failed") {
		t.Fatalf("expected classified client_read_failed reason on upgrade failure, got: %s", logBuf.String())
	}

	logBuf.Reset()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		relay.Serve(w, r, "user_1")
	}))
	t.Cleanup(server.Close)
	conn, ctx := dial(t, server)
	send(t, conn, ctx, `{"type":"session.start","session":{"model":"gemini-3.8-live","audio":{"output":{"voice":"Puck"}}}}`)
	frame := read(t, conn, ctx)
	if frame["type"] != "error" {
		t.Fatalf("frame = %v", frame)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && !strings.Contains(logBuf.String(), "voice live open failed") {
		time.Sleep(10 * time.Millisecond)
	}
	logs := logBuf.String()
	if !strings.Contains(logs, "reason=upstream_open_failed") {
		t.Fatalf("expected classified upstream_open_failed reason, got: %s", logs)
	}
	for _, forbidden := range []string{"gemini-secret-api-key", "gemini-url-secret", "127.0.0.1:1"} {
		if strings.Contains(logs, forbidden) {
			t.Fatalf("raw dial error or secret %q leaked into log: %s", forbidden, logs)
		}
	}
}

// lockedBuffer is a bytes.Buffer safe for a handler goroutine to log into while the test reads it.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *lockedBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}
