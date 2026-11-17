package openrouter

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func enumCap(values ...string) components.CapabilityDescriptor {
	return components.CapabilityDescriptor{EnumCapability: &components.EnumCapability{Values: values}}
}

func rangeCap(min, max float64) components.CapabilityDescriptor {
	return components.CapabilityDescriptor{RangeCapability: &components.RangeCapability{Min: min, Max: max}}
}

func TestCanvasImagesCleanNameAndMakerExtraction(t *testing.T) {
	cases := []struct {
		id, name, wantMaker, wantName string
	}{
		{"black-forest-labs/flux.2-pro", "Black Forest Labs: FLUX.2 Pro", "Black Forest Labs", "FLUX.2 Pro"},
		{"google/gemini-nano-banana-2.1", "Google:  Nano Banana 2.1 ", "Google", "Nano Banana 2.1"},
		{"openai/gpt-image-1", "GPT Image 1", "openai", "GPT Image 1"},
		{"standalone-model", "Standalone Model", "Standalone Model", "Standalone Model"},
		{"acme/empty-clean", "Acme:   ", "Acme", "Acme:   "},
	}
	for _, tc := range cases {
		got := imageModel(components.ImageModelListItem{ID: tc.id, Name: tc.name}, nil)
		if got.Maker != tc.wantMaker || got.Name != tc.wantName {
			t.Fatalf("%s (%q): maker=%q name=%q, want maker=%q name=%q", tc.id, tc.name, got.Maker, got.Name, tc.wantMaker, tc.wantName)
		}
	}
}

func TestCanvasImagesGeminiExpandedSchedulesAndInputTextTolerance(t *testing.T) {
	flash25 := imageModel(components.ImageModelListItem{ID: "google/gemini-2.5-flash-image", Name: "Google: Nano Banana"}, &components.ImageEndpoint{
		ProviderSlug:        "google-ai-studio",
		SupportedParameters: map[string]components.CapabilityDescriptor{"aspect_ratio": enumCap("1:1", "16:9")},
		Pricing: []components.ImagePricingEntry{
			{Billable: components.BillableInputText, Unit: components.UnitToken, CostUsd: 0.0000003},
			{Billable: components.BillableInputFont, Unit: components.UnitRequest, CostUsd: 0.001},
			{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00003},
		},
	})
	if flash25.Price.Estimate != "estimated" || flash25.Price.ByResolution[""] != "0.0387" || flash25.Price.RateUSD != "0.00003" || flash25.Price.RateUnit != "token" {
		t.Fatalf("gemini-2.5-flash-image price=%#v", flash25.Price)
	}
	req := inference.ImageRequest{N: 2}
	if est, err := inference.EstimateImage(&req, flash25); err != nil || est != "0.0774" {
		t.Fatalf("gemini-2.5-flash-image estimate=%s err=%v", est, err)
	}

	preview25 := imageModel(components.ImageModelListItem{ID: "google/gemini-2.5-flash-image-preview"}, &components.ImageEndpoint{
		ProviderSlug: "google-ai-studio",
		Pricing:      []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00003}},
	})
	if preview25.Price.ByResolution[""] != "0.0387" {
		t.Fatalf("gemini-2.5-flash-image-preview price=%#v", preview25.Price)
	}

	banana21 := imageModel(components.ImageModelListItem{ID: "google/gemini-nano-banana-2.1"}, &components.ImageEndpoint{
		ProviderSlug:        "google-ai-studio",
		SupportedParameters: map[string]components.CapabilityDescriptor{"resolution": enumCap("1K", "2K", "4K")},
		Pricing:             []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00006}},
	})
	if banana21.Price.ByResolution["1K"] != "0.0672" || banana21.Price.ByResolution["2K"] != "0.1008" || banana21.Price.ByResolution["4K"] != "0.2268" {
		t.Fatalf("gemini-nano-banana-2.1 price=%#v", banana21.Price)
	}

	for _, slug := range []string{"google/gemini-3.1-flash-lite-image", "google/gemini-3.1-flash-lite-image-preview", "google/gemini-3.1-flash-image-preview"} {
		m := imageModel(components.ImageModelListItem{ID: slug}, &components.ImageEndpoint{
			ProviderSlug:        "google-ai-studio",
			SupportedParameters: map[string]components.CapabilityDescriptor{"resolution": enumCap("512", "1K", "2K", "4K")},
			Pricing:             []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00004}},
		})
		if m.Price.Estimate != "estimated" || m.Price.ByResolution["512"] != "0.02988" || m.Price.ByResolution["4K"] != "0.1008" {
			t.Fatalf("%s price=%#v", slug, m.Price)
		}
	}

	proPreview := imageModel(components.ImageModelListItem{ID: "google/gemini-3-pro-image-preview"}, &components.ImageEndpoint{
		ProviderSlug:        "google-ai-studio",
		SupportedParameters: map[string]components.CapabilityDescriptor{"resolution": enumCap("1K", "2K", "4K"), "input_references": rangeCap(0, 4)},
		Pricing: []components.ImagePricingEntry{
			{Billable: components.BillableInputImage, Unit: components.UnitToken, CostUsd: 0.000002},
			{Billable: components.BillableInputReference, Unit: components.UnitToken, CostUsd: 0.000005},
			{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00012},
		},
	})
	if proPreview.ReferencePriceUSD != "0.0028" || proPreview.Price.ByResolution["2K"] != "0.1344" {
		t.Fatalf("gemini-3-pro-image-preview=%#v ref=%s", proPreview.Price, proPreview.ReferencePriceUSD)
	}
}

func TestCanvasImagesOpenAIFamiliesAndAutoRejection(t *testing.T) {
	for _, slug := range []string{"openai/gpt-image-2", "openai/gpt-image-2.5-flare", "openai/gpt-image-2.6-sunburst", "openai/gpt-image-2.6-flare", "openai/gpt-5.4-image-2"} {
		m := imageModel(components.ImageModelListItem{ID: slug, Name: "OpenAI: Flare"}, &components.ImageEndpoint{
			ProviderSlug: "openai",
			SupportedParameters: map[string]components.CapabilityDescriptor{
				"aspect_ratio": enumCap("1:1", "3:2", "2:3", "auto"),
				"quality":      enumCap("auto", "low", "medium", "high"),
			},
			Pricing: []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00003}},
		})
		if m.Price.Estimate != "estimated" || m.Price.ByResolution[""] != "0.05268" || m.Price.RateUSD != "0.00003" || m.Price.RateUnit != "token" {
			t.Fatalf("%s price=%#v", slug, m.Price)
		}
		req := inference.ImageRequest{N: 1, Params: inference.ImageParams{AspectRatio: "3:2", Quality: "medium"}}
		if est, err := inference.EstimateImage(&req, m); err != nil || est != "0.01029" || req.Size != "1536x1024" {
			t.Fatalf("%s estimate=%s size=%s err=%v", slug, est, req.Size, err)
		}
		for _, autoParams := range []inference.ImageParams{{AspectRatio: "auto"}, {Quality: "auto"}} {
			bad := inference.ImageRequest{N: 1, Params: autoParams}
			if _, err := inference.EstimateImage(&bad, m); err == nil {
				t.Fatalf("%s admitted auto param %#v", slug, autoParams)
			}
		}
	}

	for _, slug := range []string{"openai/gpt-image-1", "openai/gpt-image-1-mini", "openai/gpt-5-image", "openai/gpt-5-image-mini"} {
		m := imageModel(components.ImageModelListItem{ID: slug, Name: "OpenAI: GPT Image 1"}, &components.ImageEndpoint{
			ProviderSlug: "openai",
			SupportedParameters: map[string]components.CapabilityDescriptor{
				"aspect_ratio": enumCap("1:1", "3:2", "2:3", "16:9", "auto"),
				"quality":      enumCap("auto", "low", "medium", "high", "ultra"),
			},
			Pricing: []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00004}},
		})
		if m.Price.Estimate != "estimated" || m.Price.ByResolution[""] != "0.1664" {
			t.Fatalf("%s price=%#v", slug, m.Price)
		}
		if len(m.Params["aspect_ratio"].Values) != 3 || len(m.Params["quality"].Values) != 3 {
			t.Fatalf("%s retained unsupported aspect/quality values: %#v", slug, m.Params)
		}
		cases := []struct {
			aspect, quality, wantEst, wantSize string
		}{
			{"1:1", "low", "0.01088", "1024x1024"},
			{"3:2", "medium", "0.06272", "1536x1024"},
			{"2:3", "high", "0.2496", "1024x1536"},
		}
		for _, tc := range cases {
			req := inference.ImageRequest{N: 1, Params: inference.ImageParams{AspectRatio: tc.aspect, Quality: tc.quality}}
			if est, err := inference.EstimateImage(&req, m); err != nil || est != tc.wantEst || req.Size != tc.wantSize {
				t.Fatalf("%s %s/%s: est=%s size=%s err=%v", slug, tc.aspect, tc.quality, est, req.Size, err)
			}
		}
		autoReq := inference.ImageRequest{N: 1, Params: inference.ImageParams{Quality: "auto"}}
		if _, err := inference.EstimateImage(&autoReq, m); err == nil {
			t.Fatalf("%s admitted auto quality", slug)
		}
	}
}

func TestCanvasImagesUnitImageSurchargesAndReferenceVariants(t *testing.T) {
	m := imageModel(components.ImageModelListItem{ID: "recraft/recraft-v4"}, &components.ImageEndpoint{
		ProviderSlug:        "recraft",
		SupportedParameters: map[string]components.CapabilityDescriptor{"resolution": enumCap("1K", "2K"), "input_references": rangeCap(0, 4)},
		Pricing: []components.ImagePricingEntry{
			{Billable: components.BillableInputFont, Unit: components.UnitRequest, CostUsd: 0.005},
			{Billable: components.BillableInputText, Unit: components.UnitToken, CostUsd: 0.000001},
			{Billable: components.BillableInputReference, Unit: components.UnitImage, CostUsd: 0.01, Variant: sdk.Pointer("standard")},
			{Billable: components.BillableInputReference, Unit: components.UnitImage, CostUsd: 0.02, Variant: sdk.Pointer("hd")},
			{Billable: components.BillableInputImage, Unit: components.UnitRequest, CostUsd: 0.005},
			{Billable: components.BillableOutputImage, Unit: components.UnitImage, CostUsd: 0.04, Variant: sdk.Pointer("1K")},
			{Billable: components.BillableOutputImage, Unit: components.UnitImage, CostUsd: 0.08, Variant: sdk.Pointer("2K")},
			{Billable: components.BillableOutputImage, Unit: components.UnitRequest, CostUsd: 0.01},
		},
	})
	if m.Price.Estimate != "estimated" || m.Price.ByResolution["1K"] != "0.05" || m.Price.ByResolution["2K"] != "0.09" || m.ReferencePriceUSD != "0.025" {
		t.Fatalf("unit+surcharge model=%#v ref=%s", m.Price, m.ReferencePriceUSD)
	}
	if m.Price.RateUSD != "0.04" || m.Price.RateUnit != "image" {
		t.Fatalf("expected primary starting rate 0.04/image, got %#v", m.Price)
	}
	req := inference.ImageRequest{N: 1, Params: inference.ImageParams{Resolution: "1K"}, InputReferences: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}}
	if est, err := inference.EstimateImage(&req, m); err != nil || est != "0.075" {
		t.Fatalf("estimate=%s err=%v", est, err)
	}
}

func TestCanvasImagesUpstreamRatesAndCatalogFallback(t *testing.T) {
	megapixel := imageModel(components.ImageModelListItem{ID: "black-forest-labs/flux.2-pro", Name: "Black Forest Labs: FLUX.2 Pro"}, &components.ImageEndpoint{
		ProviderSlug: "black-forest-labs",
		Pricing: []components.ImagePricingEntry{
			{Billable: components.BillableOutputImage, Unit: components.UnitRequest, CostUsd: 0.015},
			{Billable: components.BillableOutputImage, Unit: components.UnitMegapixel, CostUsd: 0.03},
		},
	})
	if megapixel.Price.Estimate != "unavailable" || megapixel.Price.RateUSD != "0.03" || megapixel.Price.RateUnit != "megapixel" {
		t.Fatalf("megapixel=%#v", megapixel.Price)
	}

	unknownToken := imageModel(components.ImageModelListItem{ID: "vendor/future-token-image"}, &components.ImageEndpoint{
		ProviderSlug: "vendor",
		Pricing:      []components.ImagePricingEntry{{Billable: components.BillableOutputImage, Unit: components.UnitToken, CostUsd: 0.00005}},
	})
	if unknownToken.Price.Estimate != "unavailable" || unknownToken.Price.RateUSD != "0.00005" || unknownToken.Price.RateUnit != "token" {
		t.Fatalf("unknown token=%#v", unknownToken.Price)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/images/models":
			_, _ = w.Write([]byte(`{"data":[{"id":"black-forest-labs/flux.2-pro","name":"Black Forest Labs: FLUX.2 Pro"},{"id":"hybrid/model","name":"Hybrid: Model"}]}`))
		case "/api/v1/images/models/black-forest-labs/flux.2-pro/endpoints":
			_, _ = w.Write([]byte(`{"id":"black-forest-labs/flux.2-pro","endpoints":[{"provider_name":"BFL","provider_slug":"bfl","provider_tag":"bfl","supported_parameters":{},"allowed_passthrough_parameters":[],"supports_streaming":false,"pricing":[{"billable":"output_image","unit":"megapixel","cost_usd":0.03}]}]}`))
		case "/api/v1/images/models/hybrid/model/endpoints":
			_, _ = w.Write([]byte(`{"id":"hybrid/model","endpoints":[{"provider_name":"MP","provider_slug":"mp","provider_tag":"mp","supported_parameters":{},"allowed_passthrough_parameters":[],"supports_streaming":false,"pricing":[{"billable":"output_image","unit":"megapixel","cost_usd":0.02}]},{"provider_name":"Flat","provider_slug":"flat","provider_tag":"flat","supported_parameters":{},"allowed_passthrough_parameters":[],"supports_streaming":false,"pricing":[{"billable":"output_image","unit":"image","cost_usd":0.06}]}]}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()
	noRetry := sendOnce
	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL, retry: &noRetry})
	if err != nil {
		t.Fatal(err)
	}
	models, err := client.ImageModels(context.Background())
	if err != nil || len(models) != 2 {
		t.Fatalf("models=%#v err=%v", models, err)
	}
	if models[0].Price.Estimate != "unavailable" || models[0].Price.RateUSD != "0.03" || models[0].Price.RateUnit != "megapixel" || models[0].ProviderTag != "" || models[0].Name != "FLUX.2 Pro" {
		t.Fatalf("fallback model=%#v", models[0])
	}
	req := inference.ImageRequest{N: 1}
	if _, err := inference.EstimateImage(&req, models[0]); err == nil {
		t.Fatal("unprojected megapixel fallback model was admitted for purchase")
	}
	if models[1].Price.Estimate != "exact" || models[1].Price.ByResolution[""] != "0.06" || models[1].ProviderTag != "flat" {
		t.Fatalf("hybrid model did not prefer purchasable endpoint: %#v", models[1])
	}
	raw, _ := json.Marshal(models[0].Price)
	if string(raw) != `{"unit":"image","by_resolution":{},"estimate":"unavailable","rate_usd":"0.03","rate_unit":"megapixel"}` {
		t.Fatalf("serialized price=%s", raw)
	}
}
