package openrouter

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
)

const partialChunk = `data: {"id":"gen-cut","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"Once upon"},"finish_reason":null}]}` + "\n\n"

// A dropped connection must never read as a clean end: the pinned SDK reports
// both as Next()==false with a nil Err, and a clean end is metered as success.
func TestTruncatedStreamIsNotACleanEnd(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, partialChunk) // then the connection closes: no finish_reason, no [DONE]
	}))
	defer server.Close()
	stream, err := testClient(t, server, noRetry).ChatStream(context.Background(), chatHello)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if chunk, err := stream.Recv(); err != nil || chunk.Delta != "Once upon" {
		t.Fatalf("first chunk = %+v, %v", chunk, err)
	}
	_, err = stream.Recv()
	if typed := inference.AsError(err); errors.Is(err, io.EOF) || typed.Kind != inference.KindNetwork {
		t.Fatalf("truncated stream ended with %v, want a network failure", err)
	}
}

func TestAbandonedStreamIsCanceled(t *testing.T) {
	release := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, partialChunk)
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer server.Close()
	defer close(release)
	ctx, cancel := context.WithCancel(context.Background())
	stream, err := testClient(t, server, noRetry).ChatStream(ctx, chatHello)
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if _, err := stream.Recv(); err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(20*time.Millisecond, cancel) // the client leaves mid-answer
	_, err = stream.Recv()
	if typed := inference.AsError(err); errors.Is(err, io.EOF) || typed.Kind != inference.KindCanceled {
		t.Fatalf("abandoned stream ended with %v, want canceled", err)
	}
}
