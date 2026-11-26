package http

import (
	_ "embed"
	"log/slog"
	nethttp "net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
)

//go:embed auth-completion/index.html
var browserCompletionHTML []byte

//go:embed auth-completion/exec.css
var browserCompletionCSS []byte

//go:embed auth-completion/exec-wordmark.png
var browserCompletionWordmark []byte

//go:embed auth-completion/exec-icon.png
var browserCompletionIcon []byte

const browserCompletionWriteBudget = 5 * time.Second
const browserCompletionCSP = "default-src 'none'; style-src 'self'; img-src 'self'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

func mountBrowserCompletion(r chi.Router) {
	for _, asset := range []struct {
		path, contentType string
		body              []byte
	}{
		{"/auth/continue", "text/html; charset=utf-8", browserCompletionHTML},
		{"/auth/exec.css", "text/css; charset=utf-8", browserCompletionCSS},
		{"/auth/exec-icon.png", "image/png", browserCompletionIcon},
		{"/auth/exec-wordmark.png", "image/png", browserCompletionWordmark},
	} {
		r.Handle(asset.path, browserCompletion(asset.body, asset.contentType))
	}
}

// The fixed document has no authentication authority or request-derived output.
func browserCompletion(body []byte, contentType string) nethttp.Handler {
	return nethttp.HandlerFunc(func(w nethttp.ResponseWriter, r *nethttp.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", browserCompletionCSP)
		controller := nethttp.NewResponseController(w)
		if err := controller.SetWriteDeadline(time.Now().Add(browserCompletionWriteBudget)); err != nil {
			slog.ErrorContext(r.Context(), "browser completion write deadline unsupported", "error", err)
			w.WriteHeader(nethttp.StatusServiceUnavailable)
			return
		}
		defer controller.SetWriteDeadline(time.Time{})
		status := nethttp.StatusOK
		if r.Method != nethttp.MethodGet && r.Method != nethttp.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			status = nethttp.StatusMethodNotAllowed
		} else if r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.RawPath != "" ||
			r.ContentLength != 0 || len(r.TransferEncoding) != 0 ||
			(r.Body != nil && r.Body != nethttp.NoBody) {
			status = nethttp.StatusBadRequest
		} else if len(body) == 0 || len(body) > 64<<10 {
			slog.ErrorContext(r.Context(), "browser completion response write failed", "bytes", len(body))
			status = nethttp.StatusServiceUnavailable
		}
		if status != nethttp.StatusOK {
			// Refuse unread request bodies without net/http draining them on keep-alive.
			r.Close = true
			w.Header().Set("Connection", "close")
			w.Header().Set("Content-Length", "0")
			w.WriteHeader(status)
		} else {
			w.Header().Set("Content-Type", contentType)
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
			w.WriteHeader(status)
			if r.Method == nethttp.MethodGet {
				if _, err := w.Write(body); err != nil {
					slog.ErrorContext(r.Context(), "browser completion response write failed", "error", err)
					return
				}
			}
		}
		// Small responses can stay buffered until handler return; flush before clearing the bound.
		_ = controller.Flush()
	})
}
