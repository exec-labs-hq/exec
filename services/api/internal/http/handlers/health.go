package handlers

import "net/http"

// Health is a dependency-free liveness check. Readiness belongs at deployment
// boundaries; this endpoint deliberately does not call Postgres or providers.
func Health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
