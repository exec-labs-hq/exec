package openrouter

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestCanvasImagesSunburstRecordedPricing(t *testing.T) {
	data, err := os.ReadFile("testdata/image-endpoints-gpt-image-2.5-sunburst.json")
	if err != nil {
		t.Fatal(err)
	}
	var endpoints components.ImageModelEndpointsResponse
	if err := json.Unmarshal(data, &endpoints); err != nil {
		t.Fatal(err)
	}
	model := imageModel(components.ImageModelListItem{ID: endpoints.ID}, &endpoints.Endpoints[0])
	if model.Price.Estimate != "estimated" || model.Price.ByResolution[""] != "0.05268" {
		t.Fatalf("featured Sunburst output price unavailable: %#v", model.Price)
	}
	request := inference.ImageRequest{N: 2}
	estimate, err := inference.EstimateImage(&request, model)
	if err != nil || estimate != "0.10536" || request.Params.Quality != "high" || request.Size != "1024x1024" {
		t.Fatalf("estimate=%s params=%#v err=%v", estimate, request.Params, err)
	}
	for _, params := range []inference.ImageParams{{AspectRatio: "auto"}, {Quality: "auto"}} {
		request := inference.ImageRequest{N: 1, Params: params}
		if _, err := inference.EstimateImage(&request, model); err == nil {
			t.Fatal("unbounded automatic choice was admitted")
		}
	}
}

func TestCanvasImagesSunburstCalculator(t *testing.T) {
	for _, test := range []struct {
		width, height int64
		quality       string
		want          int64
	}{
		{1024, 1024, "low", 196}, {1024, 1024, "medium", 439},
		{1024, 1024, "high", 1756}, {1024, 1024, "xhigh", 3122}, {1024, 1024, "max", 7024},
		{1536, 1024, "low", 158}, {1536, 1024, "medium", 343},
		{1536, 1024, "high", 1372}, {1536, 1024, "xhigh", 2459}, {1536, 1024, "max", 5488},
		{1024, 672, "low", 108}, {1024, 736, "low", 133},
	} {
		if got := sunburstOutputTokens(test.width, test.height, test.quality); got != test.want {
			t.Errorf("%dx%d %s: tokens=%d want=%d", test.width, test.height, test.quality, got, test.want)
		}
	}
}

func TestCanvasImagesSunburstExplicitSizeWire(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var request components.ImageGenerationRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			t.Error(err)
		}
		if request.Size == nil || *request.Size != "1536x1024" || request.Quality == nil || *request.Quality != "high" {
			t.Errorf("estimated dimensions lost in paid request: %#v", request)
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"created": 1, "data": []any{map[string]any{"b64_json": inferencetest.PNG}}})
	}))
	defer server.Close()
	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.GenerateImage(context.Background(), inference.ImageRequest{Model: "openai/gpt-image-2.5-sunburst", Prompt: "sunrise", N: 1,
		Size: "1536x1024", Params: inference.ImageParams{AspectRatio: "3:2", Quality: "high"}, ProviderTag: "openai"})
	if err != nil {
		t.Fatal(err)
	}
}
