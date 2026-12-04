package inference

import (
	"fmt"
	"sort"
)

// Provider is one configured model vendor. Each field is one capability; a nil
// field means the provider does not offer it. The struct is filled explicitly
// in cmd/api, so what a provider supports is visible at the wiring site rather
// than discovered through reflection or init-time self-registration.
type Provider struct {
	Name         string
	Chat         Chatter
	Decide       Decider
	Catalog      Catalog
	Images       ImageGenerator
	ImageCatalog ImageCatalog
	Audio        AudioGenerator
	Transcribe   Transcriber
	Dictation    PCMTranscriber
	MediaCatalog MediaCatalog
}

// Registry is the immutable set of configured providers.
type Registry struct {
	providers map[string]Provider
	names     []string
}

// NewRegistry validates and freezes the provider set.
func NewRegistry(providers ...Provider) (*Registry, error) {
	registry := &Registry{providers: make(map[string]Provider, len(providers))}
	for _, provider := range providers {
		if !validProviderName(provider.Name) {
			return nil, fmt.Errorf("provider name %q must be lowercase letters, digits, or '-'", provider.Name)
		}
		if _, duplicate := registry.providers[provider.Name]; duplicate {
			return nil, fmt.Errorf("provider %q is registered twice", provider.Name)
		}
		if provider.Chat == nil && provider.Decide == nil && provider.Catalog == nil &&
			provider.Images == nil && provider.ImageCatalog == nil &&
			provider.Audio == nil && provider.Transcribe == nil && provider.Dictation == nil &&
			provider.MediaCatalog == nil {
			return nil, fmt.Errorf("provider %q offers no capability", provider.Name)
		}
		registry.providers[provider.Name] = provider
		registry.names = append(registry.names, provider.Name)
	}
	if len(registry.names) == 0 {
		return nil, fmt.Errorf("at least one provider is required")
	}
	sort.Strings(registry.names)
	return registry, nil
}

// Lookup returns a provider by name.
func (r *Registry) Lookup(name string) (Provider, bool) {
	provider, ok := r.providers[name]
	return provider, ok
}

// Names returns provider names in a stable order.
func (r *Registry) Names() []string { return append([]string(nil), r.names...) }
