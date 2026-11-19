package http

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/media"
)

func TestMediaAudioAndTranscribeRoutesRequireAuth(t *testing.T) {
	unauthRouter := NewRouter(Dependencies{Media: &media.Handler{}})
	for _, path := range []string{"/v1/media/audio", "/v1/media/transcribe"} {
		rec := httptest.NewRecorder()
		unauthRouter.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}")))
		if rec.Code != http.StatusNotFound {
			t.Fatalf("unauthenticated deployment exposed %s with %d", path, rec.Code)
		}
	}

	auth := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer verified-token" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user")))
		})
	}
	router := NewRouter(Dependencies{Authenticate: auth, Media: &media.Handler{Service: &media.Service{}}})
	for _, path := range []string{"/v1/media/audio", "/v1/media/transcribe"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, path, strings.NewReader("{}")))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("missing bearer token on %s returned %d, want 401", path, rec.Code)
		}
	}
}

func TestMediaAudioMidStreamAbortAbortsHTTPConnectionThroughRouter(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
			return inferencetest.NewAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-router-abort", []byte("ID3\x03\x00\x00partial-bytes"), inference.Usage{}, errors.New("upstream mid-stream failure")), nil
		},
	}
	reg, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Audio: fake, MediaCatalog: fake})
	if err != nil {
		t.Fatal(err)
	}
	gw, err := inference.NewGateway(inference.GatewayConfig{
		Registry:    reg,
		Policy:      inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*"}},
		Ledger:      ledger,
		Idempotency: &inferencetest.IdempotencyStore{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gw.Stop)

	auth := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			next.ServeHTTP(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user")))
		})
	}
	server := httptest.NewServer(NewRouter(Dependencies{Authenticate: auth, Media: &media.Handler{Service: &media.Service{Gateway: gw}}}))
	t.Cleanup(server.Close)

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/audio",
		strings.NewReader(`{"kind":"music","model":"openrouter:google/lyria-3-pro-preview","prompt":"abort"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "router-abort-key-001")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, readErr := io.ReadAll(resp.Body)
	resp.Body.Close()
	if readErr == nil {
		t.Fatal("expected aborted chunked stream to produce client read error, got clean EOF")
	}
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled || entries[0].Outcome.Status != inference.OutcomePartial {
		t.Fatalf("ledger after mid-stream abort = %+v", entries)
	}
}
