package openrouter

import (
	"context"
	"strings"
	"sync"

	"github.com/OpenRouterTeam/go-sdk/models/operations"
	"github.com/exec/api/internal/inference"
)

var _ inference.ImageCatalog = (*Client)(nil)

func (c *Client) ImageModels(ctx context.Context) ([]inference.ImageModel, error) {
	return c.images.get(ctx)
}

func (c *Client) fetchImageModels(ctx context.Context) ([]inference.ImageModel, error) {
	ctx, meta := withMeta(ctx)
	listing, err := c.sdk.Images.ListModels(ctx, operations.WithRetries(c.readRetry))
	if err != nil {
		return nil, toError(err, meta)
	}
	models := []inference.ImageModel{}
	if listing == nil {
		return models, nil
	}
	if len(listing.Data) > 200 {
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	// Four endpoint reads at a time, all under the refresh's existing deadline.
	models = make([]inference.ImageModel, len(listing.Data))
	jobs := make(chan int, len(listing.Data))
	for index := range listing.Data {
		jobs <- index
	}
	close(jobs)
	var wg sync.WaitGroup
	var firstErr error
	var mu sync.Mutex
	for range min(4, len(listing.Data)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for index := range jobs {
				model := listing.Data[index]
				author, slug, ok := strings.Cut(model.ID, "/")
				if !ok || author == "" || slug == "" || strings.Contains(slug, "/") {
					continue
				}
				fetchCtx, fetchMeta := withMeta(ctx)
				endpoints, err := c.sdk.Images.ListModelEndpoints(fetchCtx, author, slug, operations.WithRetries(c.readRetry))
				if err != nil {
					mu.Lock()
					if firstErr == nil {
						firstErr = toError(err, fetchMeta)
					}
					mu.Unlock()
					continue
				}
				normalized := imageModel(model, nil)
				if endpoints != nil {
					var rateFallback *inference.ImageModel
					for _, endpoint := range endpoints.Endpoints {
						candidate := imageModel(model, &endpoint)
						if candidate.Price.Estimate != "unavailable" {
							normalized = candidate
							rateFallback = nil
							break
						}
						if rateFallback == nil && candidate.Price.RateUSD != "" {
							candidate.ProviderTag = ""
							fallback := candidate
							rateFallback = &fallback
						}
					}
					if rateFallback != nil {
						normalized = *rateFallback
					}
				}
				models[index] = normalized
			}
		}()
	}
	wg.Wait()
	filtered := make([]inference.ImageModel, 0, len(models))
	for _, model := range models {
		if model.Ref != "" {
			filtered = append(filtered, model)
		}
	}
	if len(filtered) == 0 && firstErr != nil {
		return nil, firstErr
	}
	return filtered, nil
}
