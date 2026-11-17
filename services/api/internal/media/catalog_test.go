package media

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
)

func TestCanvasImagesFeaturedFallbackAndStableOrder(t *testing.T) {
	models := []inference.ImageModel{{Ref: "openrouter:other/z", Name: "Z"}, {Ref: "openrouter:qwen/qwen-image-3-pro"}, {Ref: "openrouter:google/gemini-3.1-flash-image"}, {Ref: "openrouter:other/a", Name: "A"}}
	result := normalize(models, time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC))
	if result.Default != "openrouter:google/gemini-3.1-flash-image" || result.Models[0].Rank != 2 || result.Models[1].Rank != 6 || result.Models[2].Name != "A" {
		t.Fatalf("catalog=%#v", result)
	}
	if models[2].Featured {
		t.Fatal("normalization mutated cached provider state")
	}
	empty := normalize(nil, time.Now())
	if empty.Default != "" || empty.Models == nil {
		t.Fatal("empty catalog must be a valid empty list")
	}
}

func TestCanvasImagesCatalogSerializesRateFieldsAndOmitsWhenEmpty(t *testing.T) {
	models := []inference.ImageModel{
		{
			Ref:   "openrouter:black-forest-labs/flux.2-pro",
			Name:  "FLUX.2 Pro",
			Maker: "Black Forest Labs",
			Modes: []string{"create"},
			Price: inference.ImagePrice{Unit: "image", ByResolution: map[string]string{}, Estimate: "unavailable", RateUSD: "0.03", RateUnit: "megapixel"},
		},
		{
			Ref:   "openrouter:unpriced/model",
			Name:  "Unpriced",
			Maker: "unpriced",
			Modes: []string{"create"},
			Price: inference.ImagePrice{Unit: "image", ByResolution: map[string]string{}, Estimate: "unavailable"},
		},
	}
	catalog := normalize(models, time.Date(2026, 10, 10, 0, 0, 0, 0, time.UTC))
	payload, err := json.Marshal(catalog)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Models []struct {
			Ref   string         `json:"ref"`
			Price map[string]any `json:"price"`
		} `json:"models"`
	}
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Models) != 2 {
		t.Fatalf("models=%d", len(decoded.Models))
	}
	first, second := decoded.Models[0].Price, decoded.Models[1].Price
	if first["rate_usd"] != "0.03" || first["rate_unit"] != "megapixel" {
		t.Fatalf("expected rate fields on flux.2-pro, got %#v", first)
	}
	if _, hasRate := second["rate_usd"]; hasRate {
		t.Fatalf("expected rate_usd omitted when empty, got %s", strings.TrimSpace(string(payload)))
	}
	if _, hasUnit := second["rate_unit"]; hasUnit {
		t.Fatalf("expected rate_unit omitted when empty, got %s", strings.TrimSpace(string(payload)))
	}
}
