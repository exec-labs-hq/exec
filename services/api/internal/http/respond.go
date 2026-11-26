package http

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	nethttp "net/http"
	"time"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/observability"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type trackedWriter struct {
	nethttp.ResponseWriter
	wroteHeader bool
}

func routePattern(request *nethttp.Request) string {
	if context := chi.RouteContext(request.Context()); context != nil {
		if pattern := context.RoutePattern(); pattern != "" {
			return pattern
		}
	}
	return "/unmatched"
}

func (w *trackedWriter) WriteHeader(status int) {
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(status)
}
func (w *trackedWriter) Write(body []byte) (int, error) {
	w.wroteHeader = true
	return w.ResponseWriter.Write(body)
}

// Unwrap exposes the connection's writer to http.ResponseController, which
// streaming handlers use for per-write deadlines.
func (w *trackedWriter) Unwrap() nethttp.ResponseWriter { return w.ResponseWriter }

func (w *trackedWriter) Flush() {
	w.wroteHeader = true
	if flusher, ok := w.ResponseWriter.(nethttp.Flusher); ok {
		flusher.Flush()
	}
}
func (w *trackedWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := w.ResponseWriter.(nethttp.Hijacker)
	if !ok {
		return nil, nil, nethttp.ErrNotSupported
	}
	w.wroteHeader = true
	return hijacker.Hijack()
}
func (w *trackedWriter) Push(target string, options *nethttp.PushOptions) error {
	if pusher, ok := w.ResponseWriter.(nethttp.Pusher); ok {
		return pusher.Push(target, options)
	}
	return nethttp.ErrNotSupported
}
func (w *trackedWriter) ReadFrom(reader io.Reader) (int64, error) {
	w.wroteHeader = true
	if readerFrom, ok := w.ResponseWriter.(io.ReaderFrom); ok {
		return readerFrom.ReadFrom(reader)
	}
	return io.Copy(struct{ io.Writer }{w.ResponseWriter}, reader)
}

func recoverPanics(diagnostics *observability.Recorder) func(nethttp.Handler) nethttp.Handler {
	return func(next nethttp.Handler) nethttp.Handler {
		return nethttp.HandlerFunc(func(w nethttp.ResponseWriter, r *nethttp.Request) {
			tracked := &trackedWriter{ResponseWriter: w}
			defer func() {
				recovered := recover()
				if recovered == nil {
					return
				}
				if err, ok := recovered.(error); ok && errors.Is(err, nethttp.ErrAbortHandler) {
					panic(nethttp.ErrAbortHandler)
				}
				requestID := w.Header().Get("X-Request-ID")
				if diagnostics != nil {
					diagnostics.RecordRecoveredPanic(requestID, r.Header.Get("traceparent"), routePattern(r), recovered, r.Context())
				}
				if tracked.wroteHeader {
					// The stream already has a status/body. A second JSON envelope would
					// corrupt it; returning closes the response and gives the client EOF.
					return
				}
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Cache-Control", "no-store")
				w.WriteHeader(nethttp.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
					"code": "internal", "message": "The request could not be completed.",
					"request_id": requestID, "retryable": false,
				}})
			}()
			next.ServeHTTP(tracked, r)
		})
	}
}

func finiteRequest(next nethttp.Handler) nethttp.Handler {
	return nethttp.HandlerFunc(func(w nethttp.ResponseWriter, r *nethttp.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
		defer cancel()
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func requestID(next nethttp.Handler) nethttp.Handler {
	return nethttp.HandlerFunc(func(w nethttp.ResponseWriter, r *nethttp.Request) {
		// Generate at the service boundary. A trusted ingress can be integrated
		// later; never reflect an arbitrary client header into logs or JSON.
		id := uuid.NewString()
		w.Header().Set("X-Request-ID", id)
		ctx := requestctx.WithID(r.Context(), id)
		// The only parse on the main request path; later layers read the ctx.
		traceID, parentSpanID, _ := observability.ParseTraceparent(r.Header.Get("traceparent"))
		ctx = requestctx.WithTrace(ctx, traceID, parentSpanID)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}
