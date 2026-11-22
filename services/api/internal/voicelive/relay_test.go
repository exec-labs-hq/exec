package voicelive

import (
	"context"
	"strings"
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
