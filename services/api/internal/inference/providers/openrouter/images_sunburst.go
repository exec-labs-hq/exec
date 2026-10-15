package openrouter

import (
	"fmt"
	"slices"

	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/exec/api/internal/inference"
)

// These explicit sizes satisfy the official calculator's dimension limits.
var sunburstSizes = map[string][2]int64{
	"1:1": {1024, 1024}, "3:2": {1536, 1024}, "2:3": {1024, 1536},
	"4:3": {1024, 768}, "3:4": {768, 1024}, "16:9": {1536, 864},
	"9:16": {864, 1536}, "21:9": {1792, 768},
}

func sunburstPrice(model *inference.ImageModel, endpoint *components.ImageEndpoint) bool {
	rate := ""
	for _, line := range endpoint.Pricing {
		if line.Billable == components.BillableOutputImage {
			if line.Unit != components.UnitToken || line.Variant != nil || line.CostUsd <= 0 {
				return false
			}
			rate = money(&line.CostUsd)
		}
	}
	if rate == "" {
		return false
	}
	// Auto can choose unknown dimensions or quality after admission.
	for _, name := range []string{"aspect_ratio", "quality"} {
		param := model.Params[name]
		param.Values = slices.DeleteFunc(param.Values, func(value string) bool { return value == "auto" })
		if name == "quality" {
			param.Default = "high"
		}
		model.Params[name] = param
	}
	model.EstimatePrice = func(params inference.ImageParams) (string, string, error) {
		size, ok := sunburstSizes[params.AspectRatio]
		tokens := sunburstOutputTokens(size[0], size[1], params.Quality)
		if !ok || tokens == 0 {
			return "", "", &inference.Error{Kind: inference.KindInvalidRequest, Detail: "unsupported image dimensions or quality"}
		}
		return tokenPrice(rate, tokens), fmt.Sprintf("%dx%d", size[0], size[1]), nil
	}
	price, _, err := model.EstimatePrice(inference.ImageParams{AspectRatio: "1:1", Quality: "high"})
	if err != nil || price == "" {
		return false
	}
	model.Price.ByResolution[""], model.Price.Estimate = price, "estimated"
	return true
}

// Formula and round-half-to-even verified from OpenAI's official calculator:
// https://developers.openai.com/_astro/GptImageTokenCalculator.react.DYnvQ0Ge.js
func sunburstOutputTokens(width, height int64, quality string) int64 {
	density := map[string]int64{"low": 16, "medium": 24, "high": 48, "xhigh": 64, "max": 96}[quality]
	if width <= 0 || height <= 0 || density == 0 {
		return 0
	}
	long, short := max(width, height), min(width, height)
	numerator := density * short
	small, remainder := numerator/long, numerator%long
	if remainder*2 > long || (remainder*2 == long && small%2 == 1) {
		small++
	}
	output := density * small * (2_000_000 + width*height)
	return (output + 4_000_000 - 1) / 4_000_000
}
