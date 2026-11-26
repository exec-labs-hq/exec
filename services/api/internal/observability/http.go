package observability

import (
	"bufio"
	"net"
	"net/http"
	"time"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/go-chi/chi/v5"
)

// HTTP records authenticated request admission and terminal settlement without
// inspecting a URL path, body, header value, or response body.
func (r *Recorder) HTTP(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		started := time.Now()
		ctx := withScopeSlot(request.Context())
		traceparent := request.Header.Get("traceparent")
		// Normally the router's ingress already validated the header. Parse
		// only when this middleware is used standalone.
		if !requestctx.TraceChecked(ctx) {
			traceID, parentSpanID, _ := ParseTraceparent(traceparent)
			ctx = requestctx.WithTrace(ctx, traceID, parentSpanID)
		}
		requestID := requestctx.ID(ctx)
		if requestID == "" {
			if id := safeOpaqueID(request.Header.Get("X-Request-Id")); id != "" {
				requestID = id
				ctx = requestctx.WithID(ctx, id)
			}
		}
		request = request.WithContext(ctx)
		// chi finishes its route match inside next.ServeHTTP. Recording a route
		// before that point yields only /unmatched for group middleware.
		admissionRoute := routeTemplate(request)
		r.RecordAdmission(requestID, traceparent, admissionRoute, request.Method, request.Context())
		tracked := &responseWriter{ResponseWriter: writer, status: http.StatusOK}
		defer func() {
			route := routeTemplate(request)
			if recovered := recover(); recovered != nil {
				r.RecordCompletion(requestID, traceparent, route, request.Method, http.StatusInternalServerError, time.Since(started), request.Context())
				panic(recovered)
			}
			r.RecordCompletion(requestID, traceparent, route, request.Method, tracked.status, time.Since(started), request.Context())
		}()
		next.ServeHTTP(tracked, request)
	})
}

func routeTemplate(request *http.Request) string {
	if context := chi.RouteContext(request.Context()); context != nil {
		if pattern := context.RoutePattern(); pattern != "" {
			return pattern
		}
	}
	// Never copy the concrete path because it may contain opaque user data.
	return "/unmatched"
}

type responseWriter struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

// WriteHeader records only the first final status, as net/http ignores later
// ones. 1xx informational headers (except 101) may repeat and are not final.
func (w *responseWriter) WriteHeader(status int) {
	if w.wroteHeader {
		return
	}
	if status < 100 || status > 199 || status == http.StatusSwitchingProtocols {
		w.status = status
		w.wroteHeader = true
	}
	w.ResponseWriter.WriteHeader(status)
}
func (w *responseWriter) Write(body []byte) (int, error) {
	w.wroteHeader = true
	return w.ResponseWriter.Write(body)
}

// Unwrap exposes the connection's writer to http.ResponseController, which
// streaming handlers use for per-write deadlines.
func (w *responseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *responseWriter) Flush() {
	if value, ok := w.ResponseWriter.(http.Flusher); ok {
		w.wroteHeader = true
		value.Flush()
	}
}
func (w *responseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	value, ok := w.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, http.ErrNotSupported
	}
	conn, rw, err := value.Hijack()
	if err == nil && !w.wroteHeader {
		w.status = http.StatusSwitchingProtocols
		w.wroteHeader = true
	}
	return conn, rw, err
}
func (w *responseWriter) Push(target string, options *http.PushOptions) error {
	value, ok := w.ResponseWriter.(http.Pusher)
	if !ok {
		return http.ErrNotSupported
	}
	return value.Push(target, options)
}
