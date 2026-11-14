package voicepreview

import (
	"context"
	"net/http"
	"sync/atomic"
	"testing"
	"time"
)

func shortTimeout(t *testing.T, d time.Duration) {
	old := geminiTimeout
	geminiTimeout = d
	t.Cleanup(func() { geminiTimeout = old })
}

func TestGeminiEmptyModelDefaultsToLiveModel(t *testing.T) {
	var hits atomic.Int32
	o := &fakeOpts{chunks: [][]byte{{1, 2}}, received: make(chan map[string]any, 4)}
	srv := fakeLive(t, o, &hits)
	defer srv.Close()
	h := geminiHandler(srv)
	h.Model = ""
	if rec := call(h, `{"voice":"Puck"}`, true); rec.Code != 200 {
		t.Fatalf("status %d", rec.Code)
	}
	if m := (<-o.received)["setup"].(map[string]any)["model"]; m != "models/gemini-3.8-live" {
		t.Fatalf("model %v", m)
	}
}

func TestGeminiProviderErrorFailsImmediately(t *testing.T) {
	shortTimeout(t, 2*time.Second)
	for _, at := range []string{"setup", "turn"} {
		var hits atomic.Int32
		srv := fakeLive(t, &fakeOpts{errAt: at}, &hits)
		h := geminiHandler(srv)
		start := time.Now()
		rec := call(h, `{"voice":"Puck"}`, true)
		srv.Close()
		if rec.Code != http.StatusBadGateway || time.Since(start) > time.Second {
			t.Fatalf("%s: code %d after %v", at, rec.Code, time.Since(start))
		}
		if body := rec.Body.String(); contains(body, "secret-detail") {
			t.Fatalf("%s leaked provider text: %s", at, body)
		}
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

// The deadline starts before any wait, so a backlog behind full slots cannot outlive it.
func TestGeminiDeadlineCoversSlotWait(t *testing.T) {
	shortTimeout(t, 400*time.Millisecond)
	var hits atomic.Int32
	srv := fakeLive(t, &fakeOpts{hang: true}, &hits)
	defer srv.Close()
	h := geminiHandler(srv)
	for _, v := range []string{"Puck", "Achird"} {
		go h.audio(context.Background(), v)
	}
	time.Sleep(100 * time.Millisecond)
	start := time.Now()
	if _, err := h.audio(context.Background(), "Kore"); err == nil {
		t.Fatal("expected failure")
	}
	if d := time.Since(start); d > 450*time.Millisecond {
		t.Fatalf("waiter outlived the request deadline: %v", d)
	}
}

// A caller waiting on another caller's in-flight synthesis leaves as soon as its own context ends.
func TestGeminiWaiterCancelsPromptlyBehindSameVoiceFlight(t *testing.T) {
	shortTimeout(t, 800*time.Millisecond)
	var hits atomic.Int32
	srv := fakeLive(t, &fakeOpts{hang: true}, &hits)
	defer srv.Close()
	h := geminiHandler(srv)
	go h.audio(context.Background(), "Puck")
	time.Sleep(100 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := h.audio(ctx, "Puck"); err == nil {
		t.Fatal("expected cancellation")
	}
	if d := time.Since(start); d > 300*time.Millisecond {
		t.Fatalf("waiter was not cancellable: %v", d)
	}
	if hits.Load() != 1 {
		t.Fatalf("waiter must share the flight, sessions=%d", hits.Load())
	}
}

type countingTransport struct{ n atomic.Int32 }

func (c *countingTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	c.n.Add(1)
	return http.DefaultTransport.RoundTrip(r)
}

// The configured (instrumented) HTTP client must carry the websocket handshake.
func TestGeminiUsesConfiguredHTTPClient(t *testing.T) {
	var hits atomic.Int32
	srv := fakeLive(t, &fakeOpts{chunks: [][]byte{{1, 2}}}, &hits)
	defer srv.Close()
	h := geminiHandler(srv)
	tr := &countingTransport{}
	h.HTTP = &http.Client{Transport: tr, Timeout: 30 * time.Second}
	if rec := call(h, `{"voice":"Puck"}`, true); rec.Code != 200 {
		t.Fatalf("status %d", rec.Code)
	}
	if tr.n.Load() != 1 {
		t.Fatalf("handshake bypassed configured client: %d", tr.n.Load())
	}
}
