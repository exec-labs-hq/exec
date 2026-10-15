package openrouter

import (
	"context"
	"time"

	sdk "github.com/OpenRouterTeam/go-sdk"
	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/exec/api/internal/inference"
)

const (
	catalogPageSize = 500
	// catalogMaxPages bounds pagination against a misbehaving upstream.
	catalogMaxPages = 10
	// catalogFetchTimeout bounds one refresh. It runs detached from any
	// request, so no caller's deadline or disconnect can cut it short.
	catalogFetchTimeout = 20 * time.Second
	// catalogFailureBackoff is how long a failed refresh is remembered: the
	// stale list (or, on a cold start, the error) is served until then, so an
	// outage does not send every request to a doomed fetch.
	catalogFailureBackoff = 30 * time.Second
)

// Models lists OpenRouter's catalog, cached for the configured TTL.
func (c *Client) Models(ctx context.Context) ([]inference.Model, error) {
	return c.catalog.get(ctx)
}

func (c *Client) fetchModels(ctx context.Context) ([]inference.Model, error) {
	ctx, meta := withMeta(ctx)
	request := &operations.GetModelsRequest{Limit: sdk.Pointer(int64(catalogPageSize))}
	page, err := c.sdk.Models.List(ctx, request, operations.WithRetries(c.readRetry))
	var models []inference.Model
	for pages := 0; err == nil && page != nil && pages < catalogMaxPages; pages++ {
		for _, model := range page.Result.Data {
			models = append(models, catalogModel(model))
		}
		if page.Next == nil {
			break
		}
		page, err = page.Next()
	}
	if err != nil {
		return nil, toError(err, meta)
	}
	return models, nil
}

func catalogModel(model components.Model) inference.Model {
	out := inference.Model{
		ID:      model.ID,
		Name:    model.Name,
		Pricing: inference.Pricing{Prompt: model.Pricing.Prompt, Completion: model.Pricing.Completion},
	}
	if model.ContextLength != nil {
		out.ContextLength = *model.ContextLength
	}
	for _, modality := range model.Architecture.InputModalities {
		out.InputModalities = append(out.InputModalities, string(modality))
	}
	for _, modality := range model.Architecture.OutputModalities {
		out.OutputModalities = append(out.OutputModalities, string(modality))
	}
	for _, parameter := range model.SupportedParameters {
		out.SupportedParameters = append(out.SupportedParameters, string(parameter))
	}
	return out
}
