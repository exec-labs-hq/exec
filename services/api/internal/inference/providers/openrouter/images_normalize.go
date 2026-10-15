package openrouter

import (
	"slices"
	"strings"

	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/exec/api/internal/inference"
)

func imageModel(model components.ImageModelListItem, endpoint *components.ImageEndpoint) inference.ImageModel {
	out := inference.ImageModel{Ref: model.ID, Name: model.Name, Blurb: model.Description, Modes: []string{"create"},
		Params: map[string]inference.ImageParameter{}, Price: inference.ImagePrice{Unit: "image", ByResolution: map[string]string{}, Estimate: "unavailable"}}
	out.Maker, _, _ = strings.Cut(model.Name, ":")
	descriptors := model.SupportedParameters
	if endpoint != nil {
		descriptors = endpoint.SupportedParameters
		out.ProviderTag = endpoint.ProviderSlug
	}
	for name, descriptor := range descriptors {
		switch {
		case descriptor.EnumCapability != nil:
			out.Params[name] = inference.ImageParameter{Type: "enum", Values: slices.Clone(descriptor.EnumCapability.Values)}
		case descriptor.RangeCapability != nil:
			min, max := descriptor.RangeCapability.Min, descriptor.RangeCapability.Max
			out.Params[name] = inference.ImageParameter{Type: "range", Min: &min, Max: &max}
		case descriptor.BooleanCapability != nil:
			out.Params[name] = inference.ImageParameter{Type: "boolean"}
		}
	}
	if refs, ok := out.Params["input_references"]; ok && refs.Max != nil {
		out.MaxRefs = max(0, min(4, int(*refs.Max)))
		if out.MaxRefs > 0 {
			out.Modes = append(out.Modes, "edit")
		}
	}
	for name, preferred := range map[string]string{"resolution": "2K", "aspect_ratio": "1:1", "quality": "auto"} {
		param := out.Params[name]
		if slices.Contains(param.Values, preferred) {
			param.Default = preferred
		} else if len(param.Values) > 0 {
			param.Default = param.Values[0]
		}
		if param.Type != "" {
			out.Params[name] = param
		}
	}
	if endpoint == nil || strings.TrimSpace(endpoint.ProviderSlug) == "" {
		return out
	}
	if model.ID == "openai/gpt-image-2.5-sunburst" && sunburstPrice(&out, endpoint) {
		return out
	}
	// Native token-billed models use only documented image token quantities.
	if prices, reference, ok := imageTokenPrices(model.ID, endpoint); ok {
		out.Price.ByResolution, out.ReferencePriceUSD = prices, reference
		out.Price.Estimate = "estimated"
		return out
	}
	resolutions := out.Params["resolution"].Values
	if len(resolutions) == 0 {
		resolutions = []string{""}
	}
	prices, reference, estimate := imageUnitPrices(endpoint, resolutions)
	if prices == nil {
		return out
	}
	out.Price.ByResolution, out.ReferencePriceUSD, out.Price.Estimate = prices, reference, estimate
	return out
}
