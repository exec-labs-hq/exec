// Package http builds the Vox API HTTP surface.
package http

import (
	"github.com/go-chi/chi/v5"
	"github.com/vox/api/internal/auth"
	"github.com/vox/api/internal/http/handlers"
	authmw "github.com/vox/api/internal/http/middleware"
	nethttp "net/http"
)

type Dependencies struct {
	Auth     *handlers.Auth
	Sessions *handlers.Sessions
	Me       *handlers.Me
	Tokens   *auth.AccessTokens
}

func NewRouter(o ...Dependencies) nethttp.Handler {
	r := chi.NewRouter()
	r.Use(requestID)
	r.Get("/hello", handlers.Hello)
	if len(o) > 0 {
		d := o[0]
		if d.Auth != nil {
			r.Get("/v1/auth/google/start", d.Auth.GoogleStart)
			r.Get("/v1/auth/google/callback", d.Auth.GoogleCallback)
		}
		if d.Sessions != nil {
			r.Post("/v1/auth/exchange", d.Sessions.Exchange)
			r.Post("/v1/auth/refresh", d.Sessions.Refresh)
		}
		if d.Tokens != nil {
			r.Group(func(p chi.Router) {
				p.Use(authmw.Bearer(d.Tokens))
				if d.Sessions != nil {
					p.Post("/v1/auth/logout", d.Sessions.Logout)
				}
				if d.Me != nil {
					p.Get("/v1/me", d.Me.Get)
					p.Patch("/v1/me", d.Me.Patch)
					p.Delete("/v1/me", d.Me.Delete)
				}
			})
		}
	}
	return r
}
