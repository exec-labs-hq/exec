package http

import (
	"github.com/google/uuid"
	nethttp "net/http"
)

func requestID(next nethttp.Handler) nethttp.Handler {
	return nethttp.HandlerFunc(func(w nethttp.ResponseWriter, r *nethttp.Request) {
		// Generate at the service boundary. A trusted ingress can be integrated
		// later; never reflect an arbitrary client header into logs or JSON.
		id := uuid.NewString()
		w.Header().Set("X-Request-ID", id)
		next.ServeHTTP(w, r)
	})
}
