package ossruntime

import (
	"context"
	"net/http"

	authmw "github.com/exec/api/internal/http/middleware"
)

// bind ties one live request to the Gemini bundle it started on. When Update clears or rotates the
// key, the bundle's context is canceled, which ends every session still using the old key so a
// removed key stops spending immediately. The returned function releases the binding.
func (b *geminiBundle) bind(r *http.Request) (*http.Request, func()) {
	ctx, cancel := context.WithCancel(r.Context())
	stop := context.AfterFunc(b.ctx, cancel)
	return r.WithContext(ctx), func() {
		stop()
		cancel()
	}
}

// requireLocalOrigin refuses a WebSocket upgrade from a page on any non-local origin. Native clients
// send no Origin and pass. An allowed webview origin is dropped from the request after validation:
// the upgrader's default same-host Origin rule would otherwise refuse the webview origin, which is
// never equal to the API host, and we have already made a stricter decision.
func requireLocalOrigin(w http.ResponseWriter, r *http.Request, log func(string)) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if !authmw.IsLoopbackOrigin(origin) {
		log("non_loopback_origin")
		writeErrorEnvelope(w, r, http.StatusForbidden, "forbidden", "This connection is only available from Exec.", false)
		return false
	}
	r.Header.Del("Origin")
	return true
}
