package openrouter

import (
	"math/big"

	"github.com/OpenRouterTeam/go-sdk/models/components"
)

// Sources verified 2026-10-10: Google pricing documents image-token quantities;
// dollars always come from the endpoint fixture, never this projection.
// https://ai.google.dev/gemini-api/docs/pricing.md
func imageTokenPrices(model string, endpoint *components.ImageEndpoint) (map[string]string, string, bool) {
	var tokens map[string]int64
	var fixedOutputTokens, referenceTokens int64
	switch model {
	case "google/gemini-3-pro-image", "google/gemini-3-pro-image-preview":
		tokens = map[string]int64{"1K": 1120, "2K": 1120, "4K": 2000}
		referenceTokens = 560
	case "google/gemini-3.1-flash-image", "google/gemini-3.1-flash-image-preview",
		"google/gemini-3.1-flash-lite-image", "google/gemini-3.1-flash-lite-image-preview":
		tokens = map[string]int64{"512": 747, "1K": 1120, "2K": 1680, "4K": 2520}
	case "google/gemini-nano-banana-2.1":
		tokens = map[string]int64{"1K": 1120, "2K": 1680, "4K": 3780}
	case "google/gemini-2.5-flash-image", "google/gemini-2.5-flash-image-preview":
		fixedOutputTokens = 1290
	default:
		return nil, "", false
	}
	var outputRate, inputRate string
	for _, line := range endpoint.Pricing {
		switch line.Billable {
		case components.BillableInputText, components.BillableInputFont:
			continue
		case components.BillableOutputImage:
			if line.Unit != components.UnitToken || line.Variant != nil || line.CostUsd <= 0 {
				return nil, "", false
			}
			candidate := money(&line.CostUsd)
			if candidate == "" {
				return nil, "", false
			}
			outputRate = maxMoney(outputRate, candidate)
		case components.BillableInputImage, components.BillableInputReference:
			if line.Unit != components.UnitToken || line.Variant != nil {
				return nil, "", false
			}
			candidate := money(&line.CostUsd)
			if candidate == "" {
				return nil, "", false
			}
			inputRate = maxMoney(inputRate, candidate)
		default:
			return nil, "", false
		}
	}
	if outputRate == "" {
		return nil, "", false
	}
	prices := map[string]string{}
	descriptor := endpoint.SupportedParameters["resolution"].EnumCapability
	if fixedOutputTokens > 0 {
		if descriptor != nil && len(descriptor.Values) > 0 {
			return nil, "", false
		}
		prices[""] = tokenPrice(outputRate, fixedOutputTokens)
	} else {
		if descriptor == nil || len(descriptor.Values) == 0 {
			return nil, "", false
		}
		for _, resolution := range descriptor.Values {
			quantity, ok := tokens[resolution]
			if !ok {
				return nil, "", false
			}
			prices[resolution] = tokenPrice(outputRate, quantity)
		}
	}
	// Gemini 3 Pro references consume a documented fixed 560 tokens. Flash
	// reference tokens vary; its estimate includes output only, not input cost.
	reference := ""
	if referenceTokens > 0 && inputRate != "" {
		reference = tokenPrice(inputRate, referenceTokens)
	}
	return prices, reference, true
}

func tokenPrice(rate string, quantity int64) string {
	amount, ok := new(big.Rat).SetString(rate)
	if !ok {
		return ""
	}
	amount.Mul(amount, big.NewRat(quantity, 1))
	return formatRat(amount)
}
