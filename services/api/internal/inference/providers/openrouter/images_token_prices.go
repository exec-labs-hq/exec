package openrouter

import (
	"math/big"
	"strings"

	"github.com/OpenRouterTeam/go-sdk/models/components"
)

// Sources verified 2026-10-10: Google pricing documents image-token quantities;
// dollars always come from the endpoint fixture, never this projection.
// https://ai.google.dev/gemini-api/docs/pricing.md
func imageTokenPrices(model string, endpoint *components.ImageEndpoint) (map[string]string, string, bool) {
	var tokens map[string]int64
	switch model {
	case "google/gemini-3-pro-image":
		tokens = map[string]int64{"1K": 1120, "2K": 1120, "4K": 2000}
	case "google/gemini-3.1-flash-image":
		tokens = map[string]int64{"512": 747, "1K": 1120, "2K": 1680, "4K": 2520}
	default:
		return nil, "", false
	}
	var outputRate, inputRate string
	for _, line := range endpoint.Pricing {
		if line.Unit != components.UnitToken || line.Variant != nil {
			return nil, "", false
		}
		switch line.Billable {
		case components.BillableOutputImage:
			outputRate = money(&line.CostUsd)
		case components.BillableInputImage:
			inputRate = money(&line.CostUsd)
		default:
			return nil, "", false
		}
	}
	if outputRate == "" {
		return nil, "", false
	}
	prices := map[string]string{}
	descriptor := endpoint.SupportedParameters["resolution"].EnumCapability
	if descriptor == nil {
		return nil, "", false
	}
	for _, resolution := range descriptor.Values {
		quantity, ok := tokens[resolution]
		if !ok {
			return nil, "", false
		}
		prices[resolution] = tokenPrice(outputRate, quantity)
	}
	// Gemini 3 Pro references consume a documented fixed 560 tokens. Flash
	// reference tokens vary; its estimate includes output only, not input cost.
	reference := ""
	if model == "google/gemini-3-pro-image" && inputRate != "" {
		reference = tokenPrice(inputRate, 560)
	}
	return prices, reference, true
}

func tokenPrice(rate string, quantity int64) string {
	amount, ok := new(big.Rat).SetString(rate)
	if !ok {
		return ""
	}
	amount.Mul(amount, big.NewRat(quantity, 1))
	return strings.TrimSuffix(strings.TrimRight(amount.FloatString(12), "0"), ".")
}
