package openrouter

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestCanvasImagesRecordedCatalog(t *testing.T) {
	data, err := os.ReadFile("testdata/image-models.json")
	if err != nil {
		t.Fatal(err)
	}
	var listing components.ImageModelsListResponse
	if err := json.Unmarshal(data, &listing); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile("testdata/image-endpoints.json")
	if err != nil {
		t.Fatal(err)
	}
	var endpoints components.ImageModelEndpointsResponse
	if err := json.Unmarshal(data, &endpoints); err != nil {
		t.Fatal(err)
	}
	var source *components.ImageModelListItem
	for i := range listing.Data {
		if listing.Data[i].ID == endpoints.ID {
			source = &listing.Data[i]
			break
		}
	}
	if source == nil {
		t.Fatal("default model missing from recorded listing")
	}
	model := imageModel(*source, &endpoints.Endpoints[0])
	if model.Price.Estimate != "estimated" || model.Price.ByResolution["2K"] != "0.1344" || model.Price.ByResolution["4K"] != "0.24" || model.ReferencePriceUSD != "0.00112" {
		t.Fatalf("normalized pricing: %#v reference %s", model.Price, model.ReferencePriceUSD)
	}
	request := inference.ImageRequest{N: 2, Params: inference.ImageParams{Resolution: "4K"}, InputReferences: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}}
	estimate, err := inference.EstimateImage(&request, model)
	if err != nil || estimate != "0.48224" {
		t.Fatalf("estimate=%s err=%v", estimate, err)
	}
}

func TestCanvasImagesWireSendOnce(t *testing.T) {
	for _, status := range []int{200, 503, 403} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				if r.URL.Path != "/api/v1/images" || r.Method != "POST" {
					t.Error("unexpected image route")
				}
				if r.Header.Get("Authorization") != "Bearer test-key" {
					t.Error("missing server credential")
				}
				var request components.ImageGenerationRequest
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
				}
				if request.Model != "google/gemini-3-pro-image" || request.N == nil || *request.N != 1 || request.Resolution == nil || *request.Resolution != "2K" || len(request.InputReferences) != 1 {
					t.Errorf("request=%#v", request)
				}
				if request.Provider == nil {
					t.Error("priced endpoint is not pinned")
				} else {
					only, _ := request.Provider.Only.Get()
					fallback, _ := request.Provider.AllowFallbacks.Get()
					if only == nil || len(*only) != 1 || fallback == nil || *fallback {
						t.Error("provider routing can escape the priced endpoint")
					}
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				if status != 200 {
					_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": status, "message": "private prompt should never reach a client"}})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"created": 1, "data": []any{map[string]any{"b64_json": inferencetest.PNG, "media_type": "image/png"}}, "usage": map[string]any{"prompt_tokens": 560, "completion_tokens": 1120, "total_tokens": 1680, "cost": 0.13552}})
			}))
			defer server.Close()
			client, err := New(Config{APIKey: "test-key", BaseURL: server.URL})
			if err != nil {
				t.Fatal(err)
			}
			response, err := client.GenerateImage(context.Background(), inference.ImageRequest{Model: "google/gemini-3-pro-image", N: 1, Prompt: "sunrise", Params: inference.ImageParams{Resolution: "2K"}, InputReferences: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, ProviderTag: "google-ai-studio/global"})
			if calls.Load() != 1 {
				t.Fatalf("paid call was sent %d times", calls.Load())
			}
			if status == 200 {
				if err != nil || response.Usage.Cost != "0.13552" || len(response.Images) != 1 {
					t.Fatalf("response=%#v err=%v", response, err)
				}
			} else if err == nil || inference.AsError(err).Status != status {
				t.Fatalf("failure=%v", err)
			}
		})
	}
}

func TestCanvasImagesUnknownPricingCannotBecomeFree(t *testing.T) {
	model := components.ImageModelListItem{ID: "unknown/image", SupportedParameters: map[string]components.CapabilityDescriptor{}}
	endpoint := components.ImageEndpoint{ProviderSlug: "fake", Pricing: []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.01}}}
	if imageModel(model, &endpoint).Price.Estimate != "unavailable" {
		t.Fatal("unknown token counts were guessed")
	}
	endpoint.Pricing = []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitImage, CostUsd: 0.2, Variant: sdk.Pointer("high")}}
	projected := imageModel(model, &endpoint)
	if projected.Price.Estimate != "estimated" || projected.Price.ByResolution[""] != "0.2" {
		t.Fatal("unknown image-unit variant was not conservatively bounded")
	}
}

func TestCanvasImagesUnpinnedEndpointCannotBePriced(t *testing.T) {
	model := components.ImageModelListItem{ID: "unknown/image"}
	endpoint := components.ImageEndpoint{Pricing: []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitImage, CostUsd: 0.2}}}
	if imageModel(model, &endpoint).Price.Estimate != "unavailable" {
		t.Fatal("endpoint without a definitive provider pin was admitted")
	}
}

func TestCanvasImagesFeaturedEndpointTierVariants(t *testing.T) {
	tests := []struct{ model, resolution, price, estimate string }{
		{"black-forest-labs/flux-3-image", "2K", "0.1", "exact"},
		{"qwen/qwen-image-3-pro", "2K", "0.075", "exact"},
		{"bytedance-seed/seedream-5-0-pro", "2K", "0.09", "estimated"},
	}
	for _, test := range tests {
		t.Run(test.model, func(t *testing.T) {
			_, slug, _ := strings.Cut(test.model, "/")
			data, err := os.ReadFile("testdata/image-endpoints-" + slug + ".json")
			if err != nil {
				t.Fatal(err)
			}
			var endpoints components.ImageModelEndpointsResponse
			if err := json.Unmarshal(data, &endpoints); err != nil {
				t.Fatal(err)
			}
			model := imageModel(components.ImageModelListItem{ID: test.model}, &endpoints.Endpoints[0])
			if model.Price.ByResolution[test.resolution] != test.price || model.Price.Estimate != test.estimate {
				t.Fatalf("normalized=%#v", model.Price)
			}
		})
	}
}

func TestCanvasImagesPartialEndpointFailurePreservesHealthyModels(t *testing.T) {
	listing, err := os.ReadFile("testdata/image-models.json")
	if err != nil {
		t.Fatal(err)
	}
	endpoints, err := os.ReadFile("testdata/image-endpoints.json")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/images/models":
			_, _ = w.Write(listing)
		case "/api/v1/images/models/google/gemini-3-pro-image/endpoints":
			_, _ = w.Write(endpoints)
		default:
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":{"code":502,"message":"upstream error"}}`))
		}
	}))
	defer server.Close()
	noRetry := sendOnce
	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL, retry: &noRetry})
	if err != nil {
		t.Fatal(err)
	}
	models, err := client.ImageModels(context.Background())
	if err != nil || len(models) != 1 || models[0].Ref != "google/gemini-3-pro-image" {
		t.Fatalf("models=%#v err=%v", models, err)
	}
}
