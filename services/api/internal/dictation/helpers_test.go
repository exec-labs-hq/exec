package dictation

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/usage"
)

// fakeGoogle stands in for Gemini Transcribe Live. After activityEnd it answers with `answer`
// (nothing when `mute`), then generationComplete, as the real model does.
type fakeGoogle struct {
	t      *testing.T
	server *httptest.Server

	mu         sync.Mutex
	conns      int
	key        string
	setups     []map[string]any
	frames     []string // "start", "audio", "end" in arrival order, across connections
	answer     string
	mute       bool
	setupDelay time.Duration
	killOnEnd  bool
}

func newGoogle(t *testing.T) *fakeGoogle {
	g := &fakeGoogle{t: t, answer: "send the invoice to Rahul."}
	g.server = httptest.NewServer(http.HandlerFunc(g.serve))
	t.Cleanup(g.server.Close)
	return g
}

func (g *fakeGoogle) url() string { return "ws" + strings.TrimPrefix(g.server.URL, "http") }

func (g *fakeGoogle) serve(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer conn.CloseNow()
	g.mu.Lock()
	g.conns++
	g.key = r.Header.Get(keyHeader)
	delay := g.setupDelay
	g.mu.Unlock()
	for {
		_, data, err := conn.Read(r.Context())
		if err != nil {
			return
		}
		var frame map[string]any
		_ = json.Unmarshal(data, &frame)
		g.mu.Lock()
		if setup, ok := frame["setup"].(map[string]any); ok {
			g.setups = append(g.setups, setup)
			g.mu.Unlock()
			time.Sleep(delay)
			_ = conn.Write(r.Context(), websocket.MessageText, []byte(`{"setupComplete":{}}`))
			continue
		}
		input, _ := frame["realtimeInput"].(map[string]any)
		switch {
		case input["activityStart"] != nil:
			g.frames = append(g.frames, "start")
		case input["audio"] != nil:
			g.frames = append(g.frames, "audio")
		case input["activityEnd"] != nil:
			g.frames = append(g.frames, "end")
		}
		answer, mute, kill := g.answer, g.mute, g.killOnEnd
		isEnd := input["activityEnd"] != nil
		g.mu.Unlock()
		if !isEnd || mute {
			continue
		}
		if kill {
			return
		}
		if answer != "" {
			text, _ := json.Marshal(map[string]any{"serverContent": map[string]any{"inputTranscription": map[string]any{"text": answer}}})
			_ = conn.Write(r.Context(), websocket.MessageText, text)
		}
		_ = conn.Write(r.Context(), websocket.MessageText, []byte(`{"serverContent":{"generationComplete":true}}`))
	}
}

func (g *fakeGoogle) snapshot() (conns int, frames []string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.conns, append([]string(nil), g.frames...)
}

type fakeRecorder struct {
	mu     sync.Mutex
	events []usage.RealtimeEvent
}

func (f *fakeRecorder) RecordRealtime(_ context.Context, _ string, events []usage.RealtimeEvent) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, events...)
	return nil
}

func (f *fakeRecorder) all() []usage.RealtimeEvent {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]usage.RealtimeEvent(nil), f.events...)
}

// rig is a relay served over a real WebSocket, plus the desktop side of it.
type rig struct {
	t        *testing.T
	google   *fakeGoogle
	recorder *fakeRecorder
	registry *metrics.Registry
	client   *websocket.Conn
	ctx      context.Context
	done     chan struct{}
}

func newRig(t *testing.T, tune func(*Config), lang string, google ...func(*fakeGoogle)) *rig {
	t.Helper()
	g := newGoogle(t)
	for _, adjust := range google {
		adjust(g)
	}
	rec := &fakeRecorder{}
	registry := metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
	cfg := Config{APIKey: "secret", UpstreamURL: g.url(), Recorder: rec, Metrics: registry, FinalTimeout: time.Second}
	if tune != nil {
		tune(&cfg)
	}
	relay, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		relay.Serve(w, r, "user-1", lang)
	}))
	t.Cleanup(front.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(front.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.CloseNow() })
	return &rig{t: t, google: g, recorder: rec, registry: registry, client: client, ctx: ctx, done: done}
}

func (r *rig) send(frame map[string]any) {
	r.t.Helper()
	data, _ := json.Marshal(frame)
	if err := r.client.Write(r.ctx, websocket.MessageText, data); err != nil {
		r.t.Fatal(err)
	}
}

// pcm is n bytes of silence as a take.audio payload.
func pcm(n int) string { return base64.StdEncoding.EncodeToString(make([]byte, n)) }

func (r *rig) audio(n int) { r.send(map[string]any{"type": "take.audio", "data": pcm(n)}) }

func (r *rig) read() serverFrame {
	r.t.Helper()
	ctx, stop := context.WithTimeout(r.ctx, 5*time.Second)
	defer stop()
	_, data, err := r.client.Read(ctx)
	if err != nil {
		r.t.Fatalf("no frame from the relay: %v", err)
	}
	var frame serverFrame
	_ = json.Unmarshal(data, &frame)
	return frame
}

// speak runs one whole take: key down, 100ms of audio, key up.
func (r *rig) speak(id string) serverFrame {
	r.t.Helper()
	r.send(map[string]any{"type": "take.start", "take": id})
	r.audio(4800)
	r.send(map[string]any{"type": "take.end"})
	return r.read()
}

func (r *rig) metric(line string) bool {
	rec := httptest.NewRecorder()
	r.registry.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return strings.Contains(rec.Body.String(), line+"\n")
}
