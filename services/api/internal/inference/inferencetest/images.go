package inferencetest

import (
	"context"

	"github.com/exec/api/internal/inference"
)

// Images is a focused image fake; paid calls never contact a real provider.
type Images struct {
	Generate func(context.Context, inference.ImageRequest) (inference.ImageResult, error)
	Catalog  func(context.Context) ([]inference.ImageModel, error)
}

func (p *Images) GenerateImage(ctx context.Context, request inference.ImageRequest) (inference.ImageResult, error) {
	if p.Generate == nil {
		return inference.ImageResult{}, errNotConfigured
	}
	return p.Generate(ctx, request)
}

func (p *Images) ImageModels(ctx context.Context) ([]inference.ImageModel, error) {
	if p.Catalog == nil {
		return nil, errNotConfigured
	}
	return p.Catalog(ctx)
}

// PNG is a real 1x1 raster, small enough for deterministic wire tests.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg=="

func ImageModel() inference.ImageModel {
	return inference.ImageModel{Ref: "google/gemini-3-pro-image", Name: "Google image", MaxRefs: 4, Modes: []string{"create", "edit"},
		Params: map[string]inference.ImageParameter{
			"resolution":   {Type: "enum", Values: []string{"1K", "2K", "4K"}, Default: "2K"},
			"aspect_ratio": {Type: "enum", Values: []string{"1:1", "16:9"}, Default: "1:1"}},
		Price: inference.ImagePrice{Unit: "image", Estimate: "exact", ByResolution: map[string]string{"1K": "0.1344", "2K": "0.1344", "4K": "0.24"}}}
}
