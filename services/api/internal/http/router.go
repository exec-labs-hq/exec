// Package http builds the Exec API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/exec/api/internal/http/handlers"
	"github.com/go-chi/chi/v5"
)

type Dependencies struct {
	Authenticate func(nethttp.Handler) nethttp.Handler
	Webhook      *handlers.ClerkWebhook
	Usage        *handlers.Usage
	Realtime     *handlers.Realtime
}

func NewRouter(o ...Dependencies) nethttp.Handler {
	r := chi.NewRouter()
	r.Use(requestID)
	r.Use(recoverPanics)
	r.Get("/health", handlers.Health)
	if len(o) > 0 {
		d := o[0]
		if d.Webhook != nil {
			r.With(finiteRequest).Post("/v1/webhooks/clerk", d.Webhook.Handle)
		}
		if d.Authenticate != nil {
			r.Group(func(p chi.Router) {
				p.Use(d.Authenticate)
				if d.Usage != nil {
					p.With(finiteRequest).Get("/v1/usage", d.Usage.Get)
					p.With(finiteRequest).Post("/v1/usage/events", d.Usage.Record)
				}
				if d.Realtime != nil {
					p.With(finiteRequest).Post("/v1/realtime/client_secret", d.Realtime.ClientSecret)
				}
			})
		}
	}
	return r
}
