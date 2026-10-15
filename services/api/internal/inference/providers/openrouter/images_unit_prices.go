package openrouter

import (
	"math/big"
	"slices"
	"strings"

	"github.com/OpenRouterTeam/go-sdk/models/components"
)

func imageUnitPrices(endpoint *components.ImageEndpoint, resolutions []string) (map[string]string, string, string) {
	estimate, reference := "exact", ""
	for _, line := range endpoint.Pricing {
		if line.Unit != components.UnitImage {
			return nil, "", "unavailable"
		}
		if line.Billable == components.BillableInputImage {
			if line.Variant != nil {
				return nil, "", "unavailable"
			}
			reference = money(&line.CostUsd)
			continue
		}
		if line.Billable != components.BillableOutputImage {
			return nil, "", "unavailable"
		}
		if line.Variant != nil && !slices.ContainsFunc(resolutions, func(resolution string) bool { return strings.EqualFold(*line.Variant, resolution) }) {
			estimate = "estimated"
		}
	}
	prices := map[string]string{}
	for _, resolution := range resolutions {
		price := ""
		for _, line := range endpoint.Pricing {
			if line.Billable != components.BillableOutputImage {
				continue
			}
			if estimate == "exact" && line.Variant != nil && !strings.EqualFold(*line.Variant, resolution) {
				continue
			}
			candidate := money(&line.CostUsd)
			if candidate == "" {
				return nil, "", "unavailable"
			}
			if price == "" {
				price = candidate
				continue
			}
			a, _ := new(big.Rat).SetString(price)
			b, _ := new(big.Rat).SetString(candidate)
			if b.Cmp(a) > 0 {
				price = candidate
			}
		}
		if price == "" {
			return nil, "", "unavailable"
		}
		prices[resolution] = price
	}
	return prices, reference, estimate
}
