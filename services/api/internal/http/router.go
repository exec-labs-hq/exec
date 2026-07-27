// Package http builds the Exec API HTTP surface.
package http

import (
	"github.com/go-chi/chi/v5"
	"github.com/exec/api/internal/auth"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	nethttp "net/http"
)

type Dependencies struct {
	Auth        *handlers.Auth
	Sessions    *handlers.Sessions
	Me          *handlers.Me
	Tokens      *auth.AccessTokens
	Completions *handlers.Completions
	STT         *handlers.STT
	TTS         *handlers.TTS
	Usage       *handlers.Usage
}

func NewRouter(o ...Dependencies) nethttp.Handler {
	r := chi.NewRouter()
	r.Use(requestID)
	r.Use(recoverPanics)
	r.Get("/health", handlers.Health)
	if len(o) > 0 {
		d := o[0]
		if d.Auth != nil {
			r.With(finiteRequest).Get("/v1/auth/google/start", d.Auth.GoogleStart)
			r.With(finiteRequest).Get("/v1/auth/google/callback", d.Auth.GoogleCallback)
		}
		if d.Sessions != nil {
			r.With(finiteRequest).Post("/v1/auth/exchange", d.Sessions.Exchange)
			r.With(finiteRequest).Post("/v1/auth/refresh", d.Sessions.Refresh)
		}
		if d.Tokens != nil {
			r.Group(func(p chi.Router) {
				p.Use(authmw.Bearer(d.Tokens))
				if d.Completions != nil {
					p.Post("/v1/inference/completions", d.Completions.Stream)
				}
				if d.STT != nil {
					p.Get("/v1/inference/stt", d.STT.Stream)
				}
				if d.TTS != nil {
					p.Post("/v1/inference/tts", d.TTS.Stream)
				}
				if d.Usage != nil {
					p.With(finiteRequest).Get("/v1/usage", d.Usage.Get)
				}
				if d.Sessions != nil {
					p.With(finiteRequest).Post("/v1/auth/logout", d.Sessions.Logout)
				}
				if d.Me != nil {
					p.With(finiteRequest).Get("/v1/me", d.Me.Get)
					p.With(finiteRequest).Patch("/v1/me", d.Me.Patch)
					p.With(finiteRequest).Delete("/v1/me", d.Me.Delete)
				}
			})
		}
	}
	return r
}
