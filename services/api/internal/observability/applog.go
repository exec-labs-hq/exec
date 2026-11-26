package observability

import (
	"context"
	"log/slog"
	"time"

	"github.com/exec/api/internal/http/requestctx"
)

// appLogCapacity bounds queued application log lines. When the sink stalls,
// new lines are dropped (and counted) rather than blocking a request.
const appLogCapacity = 256

type appLogEntry struct {
	ctx   context.Context
	level slog.Level
	msg   string
	attrs []any
}

func (r *Recorder) startAppLogs() {
	if r.logger == nil {
		return
	}
	r.appLogs = make(chan appLogEntry, appLogCapacity)
	r.stopLogs = make(chan struct{})
	r.logsDone = make(chan struct{})
	go r.drainAppLogs()
}

func (r *Recorder) stopAppLogs() {
	if r.stopLogs == nil {
		return
	}
	close(r.stopLogs)
	deadline := time.NewTimer(shutdownDeadline)
	defer deadline.Stop()
	select {
	case <-r.logsDone:
	case <-deadline.C:
	}
}

// emit never blocks: it hands the line to the single writer goroutine or drops
// it when the queue is full or the recorder is closed.
func (r *Recorder) emit(ctx context.Context, level slog.Level, msg string, attrs ...any) {
	if r.appLogs == nil || r.closed.Load() {
		return
	}
	user, org := requestctx.ScopeFrom(ctx)
	logContext := requestctx.WithScope(
		requestctx.WithTraceID(requestctx.WithID(context.Background(), requestctx.ID(ctx)), requestctx.TraceID(ctx)),
		user, org,
	)
	entry := appLogEntry{ctx: logContext, level: level, msg: msg, attrs: attrs}
	select {
	case r.appLogs <- entry:
	default:
		r.droppedLogs.Add(1)
	}
}

// drainAppLogs is the only goroutine that touches the logger's writer.
func (r *Recorder) drainAppLogs() {
	defer close(r.logsDone)
	for {
		select {
		case entry := <-r.appLogs:
			r.logger.Log(entry.ctx, entry.level, entry.msg, entry.attrs...)
		case <-r.stopLogs:
			// Flush what is already queued, then exit.
			for {
				select {
				case entry := <-r.appLogs:
					r.logger.Log(entry.ctx, entry.level, entry.msg, entry.attrs...)
				default:
					return
				}
			}
		}
	}
}

// logCompletion writes the terminal request line. It is intentionally stricter
// than the persisted event: only already-validated protocol metadata, never
// headers, a concrete URL, or request/response content. Identity and request
// ids are added by the logging adapter from ctx.
func (r *Recorder) logCompletion(ctx context.Context, route, method string, status int, duration time.Duration) {
	if r.logger == nil || !httpMethod.MatchString(method) {
		return
	}
	r.emit(ctx, completionLevel(route, status), "http request completed",
		"method", method, "route", route, "status", status, "duration_ms", duration.Milliseconds())
}

// logPanic writes the recovered panic with the already-redacted, bounded stack.
func (r *Recorder) logPanic(ctx context.Context, route, panicType, stack string) {
	if r.logger == nil {
		return
	}
	r.emit(ctx, slog.LevelError, "request handler panicked", "route", route, "panic_type", panicType, "stack", stack)
}

// completionLevel makes failures visible at the default level while keeping a
// healthy request at info. Liveness probes are debug so they cannot drown real
// traffic.
func completionLevel(route string, status int) slog.Level {
	switch {
	case status >= 500:
		return slog.LevelError
	case status >= 400:
		return slog.LevelWarn
	case route == "/health":
		return slog.LevelDebug
	default:
		return slog.LevelInfo
	}
}
