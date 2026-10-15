package media

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestPartialImagesHTTPReturnsAndReplaysPaidOutputs(t *testing.T) {
	var calls atomic.Int32
	provider := &inferencetest.Images{
		Catalog: func(context.Context) ([]inference.ImageModel, error) {
			return []inference.ImageModel{inferencetest.ImageModel()}, nil
		},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			if calls.Add(1) == 1 {
				return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
			}
			return inference.ImageResult{}, &inference.Error{Kind: inference.KindQuotaExceeded}
		},
	}
	registry, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Images: provider, ImageCatalog: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Policy: inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*"}},
		Ledger: &inferencetest.Ledger{}, Idempotency: &inferencetest.IdempotencyStore{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	handler := &Handler{Service: &Service{Gateway: gateway}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.Images(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user")))
	}))
	t.Cleanup(server.Close)
	for attempt := range 2 {
		request, err := http.NewRequest(http.MethodPost, server.URL, strings.NewReader(`{"model":"openrouter:google/gemini-3-pro-image","prompt":"sunrise","n":2,"params":{}}`))
		if err != nil {
			t.Fatal(err)
		}
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Idempotency-Key", "generation-http-partial")
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			Images      []inference.ImageData `json:"images"`
			Status      string                `json:"status"`
			Requested   int                   `json:"requested"`
			FailureCode string                `json:"failure_code"`
		}
		err = json.NewDecoder(response.Body).Decode(&result)
		response.Body.Close()
		if err != nil || response.StatusCode != http.StatusOK || len(result.Images) != 1 || result.Status != "partial" || result.Requested != 2 || result.FailureCode != string(inference.KindQuotaExceeded) {
			t.Fatalf("HTTP %d result=%#v err=%v", response.StatusCode, result, err)
		}
		if attempt == 1 && response.Header.Get("Idempotency-Replayed") != "true" {
			t.Fatal("partial result was not replayed")
		}
	}
	if calls.Load() != 2 {
		t.Fatalf("paid batch was repurchased: %d calls", calls.Load())
	}
}
