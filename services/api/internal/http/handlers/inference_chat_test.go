package handlers

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
)

// streamGateway serves one stream whose chunks come from next, called with
// the stream's context. It records whether the stream was closed.
type streamGateway struct {
	InferenceGateway
	next   func(ctx context.Context) (inference.ChatChunk, error)
	closed chan struct{}
}

func (g *streamGateway) ChatStream(ctx context.Context, _ inference.Owner, _ inference.ChatRequest) (inference.ChatStream, error) {
	return &funcStream{ctx: ctx, next: g.next, closed: g.closed}, nil
}

type funcStream struct {
	ctx    context.Context
	next   func(ctx context.Context) (inference.ChatChunk, error)
	closed chan struct{}
	once   sync.Once
}

func (s *funcStream) Recv() (inference.ChatChunk, error) { return s.next(s.ctx) }
func (s *funcStream) Close() error                       { s.once.Do(func() { close(s.closed) }); return nil }

// connWriter is a connection-like response writer. After allow writes it
// stalls like a client that stopped reading, until its write deadline passes;
// with no deadline it would stall forever.
type connWriter struct {
	header http.Header
	allow  int

	mu        sync.Mutex
	body      bytes.Buffer
	writes    int
	deadline  time.Time
	deadlines []time.Time
}

func newConnWriter(allow int) *connWriter { return &connWriter{header: http.Header{}, allow: allow} }

func (w *connWriter) Header() http.Header { return w.header }
func (w *connWriter) WriteHeader(int)     {}
func (w *connWriter) Flush()              {}
func (w *connWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	w.writes++
	if w.writes <= w.allow {
		defer w.mu.Unlock()
		return w.body.Write(p)
	}
	deadline := w.deadline
	w.mu.Unlock()
	if deadline.IsZero() {
		select {} // a stalled client and no deadline: the bug under test
	}
	time.Sleep(time.Until(deadline))
	return 0, os.ErrDeadlineExceeded
}
func (w *connWriter) SetWriteDeadline(deadline time.Time) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.deadline = deadline
	w.deadlines = append(w.deadlines, deadline)
	return nil
}
func (w *connWriter) text() string { w.mu.Lock(); defer w.mu.Unlock(); return w.body.String() }

// shorten sets a stream deadline for one test and restores it afterwards.
func shorten(t *testing.T, target *time.Duration, value time.Duration) {
	original := *target
	*target = value
	t.Cleanup(func() { *target = original })
}

func serveStream(t *testing.T, gateway *streamGateway, w *connWriter) {
	t.Helper()
	handler := &Inference{Gateway: gateway, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	request := httptest.NewRequest(http.MethodPost, "/v1/inference/chat",
		strings.NewReader(`{"model":"fast","stream":true,"messages":[{"role":"user","content":"hi"}]}`))
	request.Header.Set("Content-Type", "application/json")
	request = request.WithContext(authmw.WithAuth(request.Context(), authmw.AuthContext{UserID: "user_stream"}))
	done := make(chan struct{})
	go func() { handler.Chat(w, request); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the stream handler never returned")
	}
	select {
	case <-gateway.closed:
	default:
		t.Fatalf("the stream was not closed; wrote %q", w.text())
	}
}

func endless(context.Context) (inference.ChatChunk, error) {
	time.Sleep(5 * time.Millisecond)
	return inference.ChatChunk{Delta: "x"}, nil
}

func TestStreamEndsWhenTheClientStopsReading(t *testing.T) {
	shorten(t, &streamWriteTimeout, 100*time.Millisecond)
	w := newConnWriter(3)
	serveStream(t, &streamGateway{next: endless, closed: make(chan struct{})}, w)
	if last := w.deadlines[len(w.deadlines)-1]; !last.IsZero() {
		t.Fatalf("the write deadline must be cleared for the next request on the connection, got %v", last)
	}
}

func TestStreamIdleAndMaxDeadlinesEndWithTimeoutEvent(t *testing.T) {
	waitForCancel := func(ctx context.Context) (inference.ChatChunk, error) {
		<-ctx.Done()
		return inference.ChatChunk{}, inference.AsError(ctx.Err())
	}
	cases := map[string]struct {
		idle, max time.Duration
		next      func(context.Context) (inference.ChatChunk, error)
	}{
		"idle: nothing arrives":          {idle: 50 * time.Millisecond, max: time.Minute, next: waitForCancel},
		"max: chunks keep arriving past": {idle: time.Minute, max: 100 * time.Millisecond, next: endless},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			shorten(t, &streamIdleTimeout, c.idle)
			shorten(t, &streamMaxDuration, c.max)
			w := newConnWriter(1 << 20)
			serveStream(t, &streamGateway{next: func(ctx context.Context) (inference.ChatChunk, error) {
				if ctx.Err() != nil {
					return inference.ChatChunk{}, inference.AsError(ctx.Err())
				}
				return c.next(ctx)
			}, closed: make(chan struct{})}, w)
			body := w.text()
			if !strings.HasSuffix(body, "\n\n") || !strings.Contains(body, "event: error\n") ||
				!strings.Contains(body, `"code":"inference_timeout"`) {
				t.Fatalf("stream must end with one timeout error event, got tail %q", tail(body))
			}
		})
	}
}

func tail(value string) string {
	if len(value) > 200 {
		return value[len(value)-200:]
	}
	return value
}
