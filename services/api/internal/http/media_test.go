package http

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/media"
)

func TestCanvasImagesHTTPFakeProviderRoundTrip(t *testing.T) {
	var calls atomic.Int32
	ledger := &inferencetest.Ledger{}
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			calls.Add(1)
			return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
		}}
	registry, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Images: provider, ImageCatalog: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{Registry: registry, Policy: inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*"}}, Ledger: ledger, Idempotency: &inferencetest.IdempotencyStore{}})
	if err != nil {
		t.Fatal(err)
	}
	defer gateway.Stop()
	auth := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != "Bearer verified-token" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			next.ServeHTTP(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user")))
		})
	}
	server := httptest.NewServer(NewRouter(Dependencies{Authenticate: auth, Media: &media.Handler{Service: &media.Service{Gateway: gateway}}}))
	defer server.Close()
	client := server.Client()
	body := `{"model":"openrouter:google/gemini-3-pro-image","prompt":"sunrise","n":2,"params":{"resolution":"2K"}}`
	for i := range 2 {
		request, err := http.NewRequest("POST", server.URL+"/v1/media/images", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Authorization", "Bearer verified-token")
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Idempotency-Key", "generation-http-key-123")
		response, err := client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		var result inference.ImageResponse
		err = json.NewDecoder(response.Body).Decode(&result)
		response.Body.Close()
		if response.StatusCode != 200 || err != nil || len(result.Images) != 2 || result.CostUSD != "0.26" || result.ID == "" {
			t.Fatalf("HTTP %d response=%#v err=%v", response.StatusCode, result, err)
		}
		if i == 1 && response.Header.Get("Idempotency-Replayed") != "true" {
			t.Fatal("replay header missing")
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("replayed provider purchase: %d calls", calls.Load())
	}
	for _, entry := range ledger.Entries() {
		if entry.Owner.UserID != "verified-user" {
			t.Fatal("identity not taken from authentication")
		}
	}
	request, _ := http.NewRequest("GET", server.URL+"/v1/media/models?kind=image", nil)
	request.Header.Set("Authorization", "Bearer verified-token")
	response, err := client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var catalog media.Catalog
	if err := json.NewDecoder(response.Body).Decode(&catalog); err != nil {
		t.Fatal(err)
	}
	if catalog.Default != "openrouter:google/gemini-3-pro-image" || len(catalog.Models) != 1 || catalog.Models[0].Name != "Nano Banana Pro" {
		t.Fatalf("catalog=%#v", catalog)
	}
}

func TestCanvasImagesRoutesRequireAuth(t *testing.T) {
	router := NewRouter(Dependencies{Media: &media.Handler{}})
	for _, path := range []string{"/v1/media/images", "/v1/media/models"} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest("POST", path, strings.NewReader("{}")))
		if response.Code != 404 {
			t.Fatalf("unauthenticated deployment exposed %s", path)
		}
	}
}

func TestCanvasImagesHTTPValidationFailsBeforePurchase(t *testing.T) {
	// A request whose body names a user must never gain identity authority.
	handler := &media.Handler{Service: &media.Service{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.Images(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified")))
	}))
	defer server.Close()
	response, err := server.Client().Post(server.URL, "application/json", strings.NewReader(`{"user_id":"untrusted"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(response.Body)
	if response.StatusCode != 400 || !strings.Contains(string(data), "invalid_request") {
		t.Fatalf("validation %d %s", response.StatusCode, data)
	}
}
