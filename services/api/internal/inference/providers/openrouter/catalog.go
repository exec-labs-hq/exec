package openrouter

import (
	"context"
	"sync"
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

// catalog caches a model list, refreshed by at most one detached fetch at a
// time. Once a list exists it is always served immediately, and refreshed in
// the background when it expires, so a provider outage degrades freshness,
// not availability. Only a cold start waits, and each waiter honors its own
// context.
type catalog struct {
	fetch func(context.Context) ([]inference.Model, error)
	ttl   time.Duration
	now   func() time.Time

	mu        sync.Mutex
	models    []inference.Model
	err       error // the last failure, served on a cold start until expiresAt
	expiresAt time.Time
	refresh   chan struct{} // closed when the running refresh ends; nil if none
}

func newCatalog(fetch func(context.Context) ([]inference.Model, error), ttl time.Duration) *catalog {
	return &catalog{fetch: fetch, ttl: ttl, now: time.Now}
}

func (c *catalog) get(ctx context.Context) ([]inference.Model, error) {
	c.mu.Lock()
	fresh := c.now().Before(c.expiresAt)
	models, err := c.models, c.err
	var done <-chan struct{}
	if !fresh {
		done = c.start()
	}
	c.mu.Unlock()
	switch {
	case models != nil:
		return models, nil // fresh, or stale while a refresh runs
	case fresh:
		return nil, err // a cold-start failure, remembered for the backoff
	}
	select {
	case <-done:
	case <-ctx.Done():
		return nil, inference.AsError(ctx.Err())
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.models != nil {
		return c.models, nil
	}
	return nil, c.err
}

// start launches a refresh unless one is running, and returns its done
// channel. c.mu must be held.
func (c *catalog) start() <-chan struct{} {
	if c.refresh != nil {
		return c.refresh
	}
	done := make(chan struct{})
	c.refresh = done
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), catalogFetchTimeout)
		defer cancel()
		models, err := c.fetch(ctx)
		c.mu.Lock()
		defer c.mu.Unlock()
		if err != nil {
			c.err = err
			c.expiresAt = c.now().Add(catalogFailureBackoff)
		} else {
			if models == nil {
				models = []inference.Model{}
			}
			c.models, c.err = models, nil
			c.expiresAt = c.now().Add(c.ttl)
		}
		c.refresh = nil
		close(done)
	}()
	return done
}
