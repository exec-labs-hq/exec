package ossruntime

import (
	"context"
	"net/http"
	"sync"

	"github.com/exec/api/internal/http/handlers"
)

type dictationRoute struct {
	handler *handlers.Dictation

	mu      sync.Mutex
	retired bool
	active  map[context.Context]context.CancelFunc
}

// bind registers the session under the same lock that retires the route. A
// warm socket cannot dispatch more work with an old key after an update.
func (route *dictationRoute) bind(req *http.Request) (*http.Request, func()) {
	ctx, cancel := context.WithCancel(req.Context())
	route.mu.Lock()
	if route.retired {
		cancel()
	} else {
		route.active[ctx] = cancel
	}
	route.mu.Unlock()
	return req.WithContext(ctx), func() {
		cancel()
		route.mu.Lock()
		delete(route.active, ctx)
		route.mu.Unlock()
	}
}

func (route *dictationRoute) retire() {
	route.mu.Lock()
	defer route.mu.Unlock()
	route.retired = true
	for _, cancel := range route.active {
		cancel()
	}
	clear(route.active)
}

// refreshDictationLocked selects one provider for new sockets. The old socket's
// context ends when the selected provider or its credential changes, including
// when adding Gemini replaces the OpenRouter path.
func (r *Runtime) refreshDictationLocked() {
	if gemini := r.gemini.Load(); gemini != nil {
		r.setDictationLocked(gemini.dictation)
	} else if openRouter := r.openRouter.Load(); openRouter != nil {
		r.setDictationLocked(openRouter.dictation)
	} else {
		r.setDictationLocked(nil)
	}
}

func (r *Runtime) setDictationLocked(handler *handlers.Dictation) {
	prev := r.dictation.Load()
	if prev != nil && prev.handler == handler {
		return
	}
	var next *dictationRoute
	if handler != nil {
		next = &dictationRoute{handler: handler, active: make(map[context.Context]context.CancelFunc)}
	}
	r.dictation.Store(next)
	if prev != nil {
		prev.retire()
	}
}

// DictationAdapter dispatches to Gemini when configured, otherwise OpenRouter.
type DictationAdapter struct{ rt *Runtime }

func (a *DictationAdapter) Connect(w http.ResponseWriter, r *http.Request) {
	if !requireAuth(w, r) {
		return
	}
	if !requireLocalOrigin(w, r, func(reason string) {
		a.rt.logger().WarnContext(r.Context(), "oss dictation request refused", "reason", reason)
	}) {
		return
	}
	route := a.rt.dictation.Load()
	if route == nil {
		a.rt.logger().WarnContext(r.Context(), "oss dictation request refused", "reason", "provider_not_configured")
		writeErrorEnvelope(w, r, http.StatusServiceUnavailable, codeVoiceNotConfigured,
			"Add an OpenRouter or Google Gemini API key to use dictation.", false)
		return
	}
	bound, release := route.bind(r)
	defer release()
	route.handler.Connect(w, bound)
}
