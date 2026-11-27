package metrics

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	chimw "github.com/go-chi/chi/v5/middleware"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Handler serves the Prometheus exposition. Mount it only on an internal
// listener: it is not authenticated.
func (r *Registry) Handler() http.Handler {
	return promhttp.HandlerFor(r.prom, promhttp.HandlerOpts{Registry: r.prom})
}

// HTTP records request count, duration, and in-flight requests per route
// template. Mount it inside the panic-recovery middleware so a panic reaches
// it first: it counts the panic, records the request as a 500, and re-panics.
//
// The route comes from chi's matched pattern, read after the handler runs
// because chi finishes matching inside next. The concrete path is never used,
// since it can carry opaque user data.
func (r *Registry) HTTP(next http.Handler) http.Handler {
	if r == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		started := time.Now()
		wrapped := chimw.NewWrapResponseWriter(w, req.ProtoMajor)
		r.Add(APIHTTPInFlightRequests, 1, nil)
		defer func() {
			r.Add(APIHTTPInFlightRequests, -1, nil)
			status := wrapped.Status()
			recovered := recover()
			if recovered != nil {
				if !isAbort(recovered) {
					r.Inc(APIPanicsTotal, nil)
					status = http.StatusInternalServerError
				} else if status == 0 {
					status = http.StatusInternalServerError
				}
			}
			route := routeTemplate(req)
			r.Inc(APIHTTPRequestsTotal, Labels{"route": route, "status_class": statusClass(status)})
			r.Observe(APIHTTPRequestDurationSeconds, time.Since(started).Seconds(), Labels{"route": route})
			if recovered != nil {
				panic(recovered)
			}
		}()
		next.ServeHTTP(wrapped, req)
	})
}

func isAbort(recovered any) bool {
	err, ok := recovered.(error)
	return ok && errors.Is(err, http.ErrAbortHandler)
}

func routeTemplate(req *http.Request) string {
	if rctx := chi.RouteContext(req.Context()); rctx != nil {
		if pattern := rctx.RoutePattern(); pattern != "" {
			return pattern
		}
	}
	return "/unmatched"
}

// statusClass maps a status to its class. A response with no explicit status
// (0) is an implicit 200.
func statusClass(status int) string {
	if status == 0 {
		status = http.StatusOK
	}
	return strconv.Itoa(status/100) + "xx"
}
