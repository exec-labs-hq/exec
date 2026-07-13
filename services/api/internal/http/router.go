// Package http builds the Vox API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/go-chi/chi/v5"
	"github.com/vox/api/internal/http/handlers"
)

func NewRouter() nethttp.Handler {
	r := chi.NewRouter()
	r.Get("/hello", handlers.Hello)
	return r
}
