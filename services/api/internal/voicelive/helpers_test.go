package voicelive

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// fakeUpstream stands in for OpenAI: it records what it receives and lets a test push frames back.
type fakeUpstream struct {
	t      *testing.T
	server *httptest.Server
	mu     sync.Mutex
	auth   string
	frames []map[string]any
	push   chan string
	closed chan struct{}
}

func newUpstream(t *testing.T) *fakeUpstream {
	u := &fakeUpstream{t: t, push: make(chan string, 8), closed: make(chan struct{})}
	u.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer close(u.closed)
		u.mu.Lock()
		u.auth = r.Header.Get("Authorization")
		u.mu.Unlock()
		ctx := r.Context()
		go func() {
			for {
				select {
				case frame := <-u.push:
					_ = conn.Write(ctx, websocket.MessageText, []byte(frame))
				case <-ctx.Done():
					return
				}
			}
		}()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				return
			}
			var frame map[string]any
			_ = json.Unmarshal(data, &frame)
			u.mu.Lock()
			u.frames = append(u.frames, frame)
			u.mu.Unlock()
		}
	}))
	t.Cleanup(u.server.Close)
	return u
}

func (u *fakeUpstream) received() []map[string]any {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]map[string]any(nil), u.frames...)
}

func (u *fakeUpstream) waitFor(n int) []map[string]any {
	u.t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if got := u.received(); len(got) >= n {
			return got
		}
		time.Sleep(5 * time.Millisecond)
	}
	u.t.Fatalf("upstream got %d frames, want %d: %v", len(u.received()), n, u.received())
	return nil
}

func relayFor(t *testing.T, upstream *fakeUpstream, mutate func(*Config)) *httptest.Server {
	cfg := Config{
		APIKey: "sk-server-secret", UpstreamURL: upstream.server.URL,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
	if mutate != nil {
		mutate(&cfg)
	}
	relay, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		relay.Serve(w, r, "user_1")
	}))
	t.Cleanup(server.Close)
	return server
}

func dial(t *testing.T, server *httptest.Server) (*websocket.Conn, context.Context) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	conn, _, err := websocket.Dial(ctx, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.CloseNow() })
	return conn, ctx
}

func send(t *testing.T, conn *websocket.Conn, ctx context.Context, frame string) {
	t.Helper()
	if err := conn.Write(ctx, websocket.MessageText, []byte(frame)); err != nil {
		t.Fatal(err)
	}
}

func read(t *testing.T, conn *websocket.Conn, ctx context.Context) map[string]any {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	var frame map[string]any
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("%s: %v", data, err)
	}
	return frame
}
