package openrouter

import (
	"math/big"
	"slices"
	"strings"

	"github.com/OpenRouterTeam/go-sdk/models/components"
)

func imageUnitPrices(endpoint *components.ImageEndpoint, resolutions []string) (map[string]string, string, string) {
	estimate := "exact"
	unmatchedOutputVariant, hasUnitImageOutput, hasInputPricing := false, false, false
	var maxInputImage *big.Rat
	inputSurcharge := new(big.Rat)
	outputSurcharge := new(big.Rat)

	for _, line := range endpoint.Pricing {
		switch line.Billable {
		case components.BillableInputFont, components.BillableInputText:
			continue
		case components.BillableInputImage, components.BillableInputReference:
			if line.Unit != components.UnitImage && line.Unit != components.UnitRequest {
				return nil, "", "unavailable"
			}
			amount, ok := parseMoney(&line.CostUsd)
			if !ok {
				return nil, "", "unavailable"
			}
			hasInputPricing = true
			if line.Unit == components.UnitRequest {
				inputSurcharge.Add(inputSurcharge, amount)
				estimate = "estimated"
				continue
			}
			if line.Variant != nil {
				estimate = "estimated"
			}
			if maxInputImage == nil || amount.Cmp(maxInputImage) > 0 {
				maxInputImage = amount
			}
		case components.BillableOutputImage:
			amount, ok := parseMoney(&line.CostUsd)
			if !ok {
				return nil, "", "unavailable"
			}
			if line.Unit == components.UnitRequest {
				outputSurcharge.Add(outputSurcharge, amount)
				estimate = "estimated"
				continue
			}
			if line.Unit != components.UnitImage {
				return nil, "", "unavailable"
			}
			hasUnitImageOutput = true
			if line.Variant != nil && !slices.ContainsFunc(resolutions, func(resolution string) bool { return strings.EqualFold(*line.Variant, resolution) }) {
				unmatchedOutputVariant = true
				estimate = "estimated"
			}
		default:
			return nil, "", "unavailable"
		}
	}
	if !hasUnitImageOutput {
		return nil, "", "unavailable"
	}
	reference := ""
	if hasInputPricing {
		refTotal := new(big.Rat).Set(inputSurcharge)
		if maxInputImage != nil {
			refTotal.Add(refTotal, maxInputImage)
		}
		reference = formatRat(refTotal)
	}
	prices := map[string]string{}
	for _, resolution := range resolutions {
		var maxOutput *big.Rat
		for _, line := range endpoint.Pricing {
			if line.Billable != components.BillableOutputImage || line.Unit != components.UnitImage {
				continue
			}
			if !unmatchedOutputVariant && line.Variant != nil && !strings.EqualFold(*line.Variant, resolution) {
				continue
			}
			candidate, ok := parseMoney(&line.CostUsd)
			if !ok {
				return nil, "", "unavailable"
			}
			if maxOutput == nil || candidate.Cmp(maxOutput) > 0 {
				maxOutput = candidate
			}
		}
		if maxOutput == nil {
			return nil, "", "unavailable"
		}
		sum := new(big.Rat).Set(maxOutput)
		if outputSurcharge.Sign() > 0 {
			sum.Add(sum, outputSurcharge)
		}
		prices[resolution] = formatRat(sum)
	}
	return prices, reference, estimate
}
