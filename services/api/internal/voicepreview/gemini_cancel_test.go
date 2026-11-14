package voicepreview

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/voicelive"
)

// firstHangsFakeLive hangs the first connection until the client leaves, then serves normally.
type firstHangsFakeLive struct {
	srv     *httptest.Server
	hits    atomic.Int32
	started chan struct{} // the first connection received its setup
	closed  chan struct{} // the first connection ended
	hangs   bool          // whether the first connection hangs
}

func newFirstHangs(t *testing.T, hangs bool) *firstHangsFakeLive {
	f := &firstHangsFakeLive{started: make(chan struct{}, 1), closed: make(chan struct{}, 1), hangs: hangs}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := f.hits.Add(1)
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		ctx := r.Context()
		if _, _, err := c.Read(ctx); err != nil {
			return
		}
		if n == 1 && f.hangs {
			f.started <- struct{}{}
			_, _, _ = c.Read(ctx) // returns when the client closes the socket
			f.closed <- struct{}{}
			return
		}
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"setupComplete":{}}`))
		_, _, _ = c.Read(ctx)
		b, _ := json.Marshal(map[string]any{"serverContent": map[string]any{"modelTurn": map[string]any{"parts": []any{
			map[string]any{"inlineData": map[string]any{"mimeType": "audio/pcm;rate=24000", "data": "AQI="}}}}}})
		_ = c.Write(ctx, websocket.MessageText, b)
		_ = c.Write(ctx, websocket.MessageText, []byte(`{"serverContent":{"turnComplete":true}}`))
		_, _, _ = c.Read(ctx)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *firstHangsFakeLive) handler() *Handler {
	return &Handler{Provider: "gemini", APIKey: "k", Model: "gemini-3.8-live",
		UpstreamURL: "ws" + strings.TrimPrefix(f.srv.URL, "http")}
}

func waitUntil(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func waiters(h *Handler, voice string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	_, ok := h.flights[voice]
	return ok
}

type result struct {
	c   clip
	err error
}

func asyncAudio(h *Handler, ctx context.Context, voice string) chan result {
	out := make(chan result, 1)
	go func() { c, err := h.audio(ctx, voice); out <- result{c, err} }()
	return out
}

// The leader leaves while its provider session is active. Its socket and slot are released, and a
// healthy waiter for the same voice runs a replacement synthesis that succeeds and is cached.
func TestCancelledLeaderDuringUpstreamWorkLetsAWaiterReplaceIt(t *testing.T) {
	f := newFirstHangs(t, true)
	h := f.handler()
	leaderCtx, cancel := context.WithCancel(context.Background())
	leader := asyncAudio(h, leaderCtx, "Puck")
	<-f.started
	waiter := asyncAudio(h, context.Background(), "Puck")
	waitUntil(t, "waiter to join", func() bool { return waiters(h, "Puck") })
	cancel()
	if r := <-leader; r.err == nil {
		t.Fatal("the cancelled leader must not succeed")
	}
	r := <-waiter
	if r.err != nil || r.c.mime != "audio/wav" || len(r.c.data) <= 44 {
		t.Fatalf("waiter result %v (%d bytes)", r.err, len(r.c.data))
	}
	select {
	case <-f.closed:
	case <-time.After(3 * time.Second):
		t.Fatal("the cancelled leader's provider socket was not released")
	}
	if f.hits.Load() != 2 || len(h.slots) != 0 {
		t.Fatalf("sessions=%d slots in use=%d", f.hits.Load(), len(h.slots))
	}
	if h.cached("Puck") == nil {
		t.Fatal("the replacement synthesis was not cached")
	}
}

// The leader leaves while still queued for a provider slot: no provider session was ever opened for
// it, and the waiter starts its own as soon as capacity is free.
func TestCancelledLeaderWaitingForASlotLetsAWaiterReplaceIt(t *testing.T) {
	f := newFirstHangs(t, false)
	h := f.handler()
	h.slotsOnce.Do(func() { h.slots = make(chan struct{}, maxGeminiActive) })
	for i := 0; i < maxGeminiActive; i++ {
		h.slots <- struct{}{}
	}
	leaderCtx, cancel := context.WithCancel(context.Background())
	leader := asyncAudio(h, leaderCtx, "Puck")
	waitUntil(t, "leader to queue", func() bool { return waiters(h, "Puck") })
	waiter := asyncAudio(h, context.Background(), "Puck")
	time.Sleep(20 * time.Millisecond) // the waiter has joined the flight, or will find it gone
	cancel()
	if r := <-leader; r.err == nil {
		t.Fatal("the cancelled leader must not succeed")
	}
	if f.hits.Load() != 0 {
		t.Fatal("a cancelled slot waiter opened a provider session")
	}
	for i := 0; i < maxGeminiActive; i++ {
		<-h.slots
	}
	r := <-waiter
	if r.err != nil || f.hits.Load() != 1 || h.cached("Puck") == nil {
		t.Fatalf("replacement err=%v sessions=%d cached=%v", r.err, f.hits.Load(), h.cached("Puck") != nil)
	}
}

func TestCancellationKeepsItsIdentityInsideAndProviderErrorsStayGeneric(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	h := &Handler{Provider: "gemini", APIKey: "k"}
	if _, err := h.geminiClip(ctx, "Puck"); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled = %v", err)
	}
	dead, stop := context.WithTimeout(context.Background(), time.Nanosecond)
	defer stop()
	<-dead.Done()
	if _, err := h.geminiClip(dead, "Puck"); !errors.Is(err, errGemini) {
		t.Fatalf("an expired deadline must stay generic, got %v", err)
	}
}

func TestPreviewFollowsTheLiveVoicePolicyAndTheSharedCatalog(t *testing.T) {
	var hits atomic.Int32
	srv := fakeLive(t, &fakeOpts{chunks: [][]byte{{1, 2}}}, &hits)
	defer srv.Close()
	h := geminiHandler(srv)
	h.AllowedVoices = []string{"Puck", "Kore"}
	if rec := call(h, `{"voice":"Achird"}`, true); rec.Code != http.StatusBadRequest || hits.Load() != 0 {
		t.Fatalf("a voice a call would refuse previewed: %d (upstream %d)", rec.Code, hits.Load())
	}
	if rec := call(h, `{"voice":"Kore"}`, true); rec.Code != http.StatusOK {
		t.Fatalf("allowed voice: %d", rec.Code)
	}
	if !slices.Equal(Voices, voicelive.GeminiVoices) {
		t.Fatal("preview and live catalogs diverged")
	}
}
