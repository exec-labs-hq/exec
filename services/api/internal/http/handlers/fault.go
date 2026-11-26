package handlers

import (
	"log/slog"
	"net/http"

	"github.com/exec/api/internal/logging"
)

// writeFault writes an error response and, for a server-side failure, logs the
// cause. The response body deliberately carries no cause, so without this line
// a 5xx would leave an operator nothing to act on. Identity and request ids
// are added by the logging adapter from the request context.
func writeFault(w http.ResponseWriter, r *http.Request, status int, code, msg string, cause error) {
	if status >= http.StatusInternalServerError {
		slog.ErrorContext(r.Context(), "request failed", "code", code, "status", status, "error", logging.ErrorClass(cause))
	}
	writeError(w, r, status, code, msg)
}
