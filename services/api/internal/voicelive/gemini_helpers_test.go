package voicelive

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeGemini stands in for Gemini Live. It accepts several connections (for resumption).
type fakeGemini struct {
	t       *testing.T
	server  *httptest.Server
	mu      sync.Mutex
	key     string
	url     string
	frames  []map[string]any
	conns   []*websocket.Conn
	connCtx context.Context
}

func newGemini(t *testing.T) *fakeGemini {
	g := &fakeGemini{t: t}
	g.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		conn.SetReadLimit(1 << 20)
		g.mu.Lock()
		g.key, g.url = r.Header.Get("x-goog-api-key"), r.URL.String()
		g.conns = append(g.conns, conn)
		g.connCtx = r.Context()
		g.mu.Unlock()
		for {
			_, data, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			var frame map[string]any
			_ = json.Unmarshal(data, &frame)
			g.mu.Lock()
			g.frames = append(g.frames, frame)
			g.mu.Unlock()
		}
	}))
	t.Cleanup(g.server.Close)
	return g
}

func (g *fakeGemini) push(frame string) {
	g.t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		g.mu.Lock()
		if n := len(g.conns); n > 0 {
			conn, ctx := g.conns[n-1], g.connCtx
			g.mu.Unlock()
			if err := conn.Write(ctx, websocket.MessageText, []byte(frame)); err != nil {
				g.t.Fatal(err)
			}
			return
		}
		g.mu.Unlock()
		time.Sleep(5 * time.Millisecond)
	}
	g.t.Fatal("no upstream connection")
}

func (g *fakeGemini) connections() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.conns)
}

func (g *fakeGemini) dropLatest() {
	g.mu.Lock()
	conn := g.conns[len(g.conns)-1]
	g.mu.Unlock()
	_ = conn.CloseNow()
}

func (g *fakeGemini) waitFor(n int) []map[string]any {
	g.t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		g.mu.Lock()
		got := append([]map[string]any(nil), g.frames...)
		g.mu.Unlock()
		if len(got) >= n {
			return got
		}
		time.Sleep(5 * time.Millisecond)
	}
	g.t.Fatalf("upstream got fewer than %d frames", n)
	return nil
}

func (g *fakeGemini) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.frames)
}

// geminiSessionStarted opens a relay, starts a session and completes setup.
func geminiSessionStarted(t *testing.T, g *fakeGemini, start string) (*websocket.Conn, context.Context) {
	t.Helper()
	conn, ctx := dial(t, relayFor(t, &fakeUpstream{server: g.server}, func(c *Config) {
		c.Provider = ProviderGemini
		c.APIKey = "gm-server-secret"
	}))
	send(t, conn, ctx, start)
	g.waitFor(1)
	g.push(`{"setupComplete":{}}`)
	if f := read(t, conn, ctx); f["type"] != "session.started" {
		t.Fatalf("frame = %v", f)
	}
	return conn, ctx
}

const geminiStartFrame = `{"type":"session.start","session":{"instructions":"be warm","delegation":{"type":"responses",` +
	`"responses":{"instructions":"delegate only","tools":[{"type":"function","name":"open_tab","description":"d",` +
	`"parameters":{"type":"object","additionalProperties":false}}]}}}}`

func b64(n int) string {
	buf := make([]byte, n)
	out, _ := json.Marshal(buf)
	return string(out[1 : len(out)-1])
}
