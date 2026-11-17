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

var gptImage1Sizes = map[string][2]int64{
	"1:1": {1024, 1024}, "3:2": {1536, 1024}, "2:3": {1024, 1536},
}

var gptImage1Tokens = map[string]map[string]int64{
	"1:1": {"low": 272, "medium": 1056, "high": 4160},
	"3:2": {"low": 400, "medium": 1568, "high": 6208},
	"2:3": {"low": 408, "medium": 1584, "high": 6240},
}

func sunburstPrice(model *inference.ImageModel, endpoint *components.ImageEndpoint) bool {
	return openAIImagePrice(model, "openai/gpt-image-2.5-sunburst", endpoint)
}

func openAIImagePrice(model *inference.ImageModel, modelID string, endpoint *components.ImageEndpoint) bool {
	estimator, ok := openAITokenEstimator(modelID)
	if !ok || model == nil || endpoint == nil {
		return false
	}
	rate := ""
	for _, line := range endpoint.Pricing {
		if line.Billable == components.BillableOutputImage {
			if line.Unit != components.UnitToken || line.Variant != nil || line.CostUsd <= 0 {
				return false
			}
			candidate := money(&line.CostUsd)
			if candidate == "" {
				return false
			}
			rate = maxMoney(rate, candidate)
		}
	}
	if rate == "" {
		return false
	}
	// Auto or undocumented aspect ratios/qualities can choose unknown token counts after admission.
	aspectParam, hasAspect := model.Params["aspect_ratio"]
	if hasAspect {
		aspectParam.Values = slices.DeleteFunc(slices.Clone(aspectParam.Values), func(value string) bool {
			_, _, ok := estimator(value, "high")
			if ok {
				return false
			}
			_, _, ok = estimator(value, "low")
			return !ok
		})
	}
	defaultAspect := "1:1"
	if len(aspectParam.Values) > 0 && !slices.Contains(aspectParam.Values, "1:1") {
		defaultAspect = aspectParam.Values[0]
	}

	qualityParam, hasQuality := model.Params["quality"]
	if hasQuality {
		qualityParam.Values = slices.DeleteFunc(slices.Clone(qualityParam.Values), func(value string) bool {
			_, tokens, ok := estimator(defaultAspect, value)
			return !ok || tokens <= 0
		})
	}
	defaultQuality := "high"
	if len(qualityParam.Values) > 0 && !slices.Contains(qualityParam.Values, "high") {
		defaultQuality = qualityParam.Values[len(qualityParam.Values)-1]
	}

	estimateFn := func(params inference.ImageParams) (string, string, error) {
		aspect := params.AspectRatio
		if aspect == "" {
			aspect = defaultAspect
		}
		quality := params.Quality
		if quality == "" {
			quality = defaultQuality
		}
		size, tokens, ok := estimator(aspect, quality)
		if !ok || tokens <= 0 {
			return "", "", &inference.Error{Kind: inference.KindInvalidRequest, Detail: "unsupported image dimensions or quality"}
		}
		price := tokenPrice(rate, tokens)
		if price == "" {
			return "", "", &inference.Error{Kind: inference.KindModelUnavailable}
		}
		return price, fmt.Sprintf("%dx%d", size[0], size[1]), nil
	}
	price, _, err := estimateFn(inference.ImageParams{AspectRatio: defaultAspect, Quality: defaultQuality})
	if err != nil || price == "" {
		return false
	}
	if hasAspect {
		if len(aspectParam.Values) == 0 {
			delete(model.Params, "aspect_ratio")
		} else {
			aspectParam.Default = defaultAspect
			model.Params["aspect_ratio"] = aspectParam
		}
	}
	if hasQuality {
		if len(qualityParam.Values) == 0 {
			delete(model.Params, "quality")
		} else {
			qualityParam.Default = defaultQuality
			model.Params["quality"] = qualityParam
		}
	}
	model.EstimatePrice = estimateFn
	model.Price.ByResolution[""], model.Price.Estimate = price, "estimated"
	return true
}

func openAITokenEstimator(modelID string) (func(aspect, quality string) ([2]int64, int64, bool), bool) {
	switch modelID {
	case "openai/gpt-image-2", "openai/gpt-image-2.5-sunburst", "openai/gpt-image-2.5-flare",
		"openai/gpt-image-2.6-sunburst", "openai/gpt-image-2.6-flare", "openai/gpt-5.4-image-2":
		return func(aspect, quality string) ([2]int64, int64, bool) {
			size, ok := sunburstSizes[aspect]
			if !ok {
				return [2]int64{}, 0, false
			}
			tokens := sunburstOutputTokens(size[0], size[1], quality)
			return size, tokens, tokens > 0
		}, true
	case "openai/gpt-image-1", "openai/gpt-image-1-mini", "openai/gpt-5-image", "openai/gpt-5-image-mini":
		return func(aspect, quality string) ([2]int64, int64, bool) {
			size, ok := gptImage1Sizes[aspect]
			if !ok {
				return [2]int64{}, 0, false
			}
			tokens := gptImage1Tokens[aspect][quality]
			return size, tokens, tokens > 0
		}, true
	default:
		return nil, false
	}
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
