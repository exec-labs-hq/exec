package media

import (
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
