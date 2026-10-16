package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/exec/api/internal/inference"
)

// Chat deadlines. The chat route is mounted outside the 15s finite-request
// budget, because a model legitimately takes longer, so it owns its bounds.
// They are variables only so tests can shorten them.
var (
	chatTimeout = 2 * time.Minute
	// streamIdleTimeout ends a stream that produced nothing for this long. It
	// also bounds the wait for the first chunk.
	streamIdleTimeout = 2 * time.Minute
	streamMaxDuration = 10 * time.Minute
	// streamWriteTimeout ends a stream whose client stopped reading. Without
	// it a write to a stalled connection blocks forever, because the server
	// has no global WriteTimeout and the watchdogs above only stop the model.
	streamWriteTimeout = 30 * time.Second
)

// SSE event names. Every stream ends with exactly one "done" or "error".
const (
	eventChunk = "chunk"
	eventDone  = "done"
	eventError = "error"
)

type chatHTTPRequest struct {
	inference.ChatRequest
	Stream bool `json:"stream,omitempty"`
}

// Chat runs a chat completion (POST /v1/inference/chat), as JSON or, when
// "stream" is true, as server-sent events.
func (h *Inference) Chat(w http.ResponseWriter, r *http.Request) {
	owner, ok := h.owner(w, r)
	if !ok {
		return
	}
	var request chatHTTPRequest
	if !h.decode(w, r, &request, chatRequestBytes) {
		return
	}
	if request.Stream {
		h.streamChat(w, r, owner, request.ChatRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), chatTimeout)
	defer cancel()
	response, err := h.Gateway.Chat(ctx, owner, request.ChatRequest)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (h *Inference) streamChat(w http.ResponseWriter, r *http.Request, owner inference.Owner, request inference.ChatRequest) {
	ctx, cancel := context.WithTimeout(r.Context(), streamMaxDuration)
	defer cancel()
	// The idle watchdog cancels the call; Recv then fails and the stream ends.
	idle := time.AfterFunc(streamIdleTimeout, cancel)
	defer idle.Stop()

	stream, err := h.Gateway.ChatStream(ctx, owner, request)
	if err != nil {
		// Nothing is written yet, so a failure to start is an ordinary response.
		h.fail(w, r, h.deadlineAware(ctx, r, err))
		return
	}
	defer stream.Close()

	events := sseWriter{w: w, controller: http.NewResponseController(w)}
	// A deadline set on the connection outlives this response; clear it so the
	// next request on a kept-alive connection starts without one.
	defer events.controller.SetWriteDeadline(time.Time{})
	header := w.Header()
	header.Set("Content-Type", "text/event-stream")
	header.Set("Cache-Control", "no-store")
	header.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	if events.flush() != nil {
		return
	}

	for {
		chunk, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			_ = events.send(eventDone, struct{}{})
			return
		}
		if err != nil {
			if r.Context().Err() != nil {
				return // the client left
			}
			h.streamFailure(r, events, inference.AsError(h.deadlineAware(ctx, r, err)))
			return
		}
		idle.Reset(streamIdleTimeout)
		if err := events.send(eventChunk, chunk); err != nil {
			if errors.Is(err, errEncode) {
				h.streamFailure(r, events, &inference.Error{Kind: inference.KindInternal, Err: err})
			}
			return
		}
	}
}

// streamFailure ends a stream with its terminal error event.
func (h *Inference) streamFailure(r *http.Request, events sseWriter, err *inference.Error) {
	h.log(r, err)
	failure := failureFor(err)
	_ = events.send(eventError, newAPIError(events.w, failure.code, failure.message, failure.retryable))
}

// deadlineAware reports our own idle or max-duration cutoff as a timeout, not
// as the caller canceling.
func (h *Inference) deadlineAware(ctx context.Context, r *http.Request, err error) error {
	if r.Context().Err() == nil && ctx.Err() != nil {
		return &inference.Error{Kind: inference.KindTimeout, Err: ctx.Err()}
	}
	return err
}

var errEncode = errors.New("event payload could not be encoded")

// sseWriter writes server-sent events, each under a fresh write deadline.
type sseWriter struct {
	w          http.ResponseWriter
	controller *http.ResponseController
}

// send writes one event. JSON never contains a raw newline, so one data line
// always carries the whole payload. It fails with errEncode when the payload
// cannot be encoded, and with the connection's error when the client stalled
// past streamWriteTimeout or left.
func (e sseWriter) send(event string, payload any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return errors.Join(errEncode, err)
	}
	if err := e.controller.SetWriteDeadline(time.Now().Add(streamWriteTimeout)); err != nil {
		return err
	}
	if _, err := io.WriteString(e.w, "event: "+event+"\ndata: "+string(data)+"\n\n"); err != nil {
		return err
	}
	return e.flush()
}

func (e sseWriter) flush() error { return e.controller.Flush() }
