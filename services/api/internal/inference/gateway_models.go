package inference

import (
	"context"
	"sort"
)

// Models lists every allowlisted model across providers that have a catalog.
// One provider's outage degrades the list instead of failing it; the call
// fails only when no catalog could be read at all.
func (g *Gateway) Models(ctx context.Context) ([]Model, error) {
	var (
		out      = []Model{}
		firstErr error
		served   bool
	)
	for _, name := range g.registry.Names() {
		provider, _ := g.registry.Lookup(name)
		if provider.Catalog == nil {
			continue
		}
		models, err := provider.Catalog.Models(ctx)
		if err != nil {
			typed := g.failure(ModelRef{Provider: name}, err)
			g.logger.WarnContext(ctx, "inference catalog unavailable", "provider", name, "error", typed)
			if firstErr == nil {
				firstErr = typed
			}
			continue
		}
		served = true
		for _, model := range models {
			ref := ModelRef{Provider: name, Model: model.ID}
			if !g.policy.Allows(ref) {
				continue
			}
			model.Ref = ref.String()
			model.Provider = name
			out = append(out, model)
		}
	}
	if !served && firstErr != nil {
		return nil, firstErr
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Ref < out[j].Ref })
	return out, nil
}
