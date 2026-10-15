package openrouter

import (
	"context"
	"encoding/json"
	"strings"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/OpenRouterTeam/go-sdk/optionalnullable"
	"github.com/exec/api/internal/inference"
)

var _ inference.ImageGenerator = (*Client)(nil)

func (c *Client) GenerateImage(ctx context.Context, request inference.ImageRequest) (inference.ImageResult, error) {
	if strings.TrimSpace(request.ProviderTag) == "" {
		return inference.ImageResult{}, &inference.Error{Kind: inference.KindModelUnavailable, Provider: Name}
	}
	ctx, meta := withMeta(ctx)
	call := components.ImageGenerationRequest{Model: request.Model, Prompt: request.Prompt, N: sdk.Pointer(int64(request.N)), Seed: request.Params.Seed,
		OutputFormat: components.ImageGenerationRequestOutputFormatPng.ToPointer(), Stream: sdk.Pointer(false)}
	if request.Size != "" {
		call.Size = sdk.Pointer(request.Size)
	}
	if request.Params.Resolution != "" {
		call.Resolution = sdk.Pointer(components.ImageGenerationRequestResolution(request.Params.Resolution))
	}
	if request.Params.AspectRatio != "" {
		call.AspectRatio = sdk.Pointer(components.ImageGenerationRequestAspectRatio(request.Params.AspectRatio))
	}
	if request.Params.Quality != "" {
		call.Quality = sdk.Pointer(components.ImageGenerationRequestQuality(request.Params.Quality))
	}
	if request.ProviderTag != "" {
		call.Provider = &components.ImageGenerationProviderPreferences{
			Only:           optionalnullable.From(sdk.Pointer([]components.ImageGenerationProviderPreferencesOnly{components.CreateImageGenerationProviderPreferencesOnlyStr(request.ProviderTag)})),
			AllowFallbacks: optionalnullable.From(sdk.Pointer(false)),
		}
	}
	for _, ref := range request.InputReferences {
		call.InputReferences = append(call.InputReferences, components.ContentPartImage{Type: components.ContentPartImageTypeImageURL,
			ImageURL: components.ContentPartImageImageURL{URL: "data:" + ref.MediaType + ";base64," + ref.B64}})
	}
	response, err := c.sdk.Images.Generate(ctx, call, operations.WithRetries(sendOnce))
	if err != nil {
		return inference.ImageResult{}, toError(err, meta)
	}
	if response == nil || response.ImageGenerationResponse == nil {
		return inference.ImageResult{}, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	data := response.ImageGenerationResponse
	result := inference.ImageResult{Model: request.Model}
	for _, image := range data.Data {
		mime := "image/png"
		if image.MediaType != nil {
			mime = *image.MediaType
		}
		result.Images = append(result.Images, inference.ImageData{MediaType: mime, B64: image.B64JSON})
	}
	if usage := data.Usage; usage != nil {
		cost, _ := usage.Cost.Get()
		result.Usage.Cost = money(cost)
		result.Usage.Raw, _ = json.Marshal(usage)
		result.Usage.Add(inference.MeterInputTokens, inference.UnitToken, usage.PromptTokens, "")
		result.Usage.Add(inference.MeterOutputTokens, inference.UnitToken, usage.CompletionTokens, "")
	}
	return result, nil
}
