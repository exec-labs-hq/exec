package inference

import (
	"context"
	"regexp"
	"strings"
)

// Catalog lists the models a provider serves.
type Catalog interface {
	Models(ctx context.Context) ([]Model, error)
}

// Model describes one model a provider serves. Adapters fill ID and the
// descriptive fields; the Gateway fills Ref and Provider.
type Model struct {
	Ref                 string   `json:"ref"`
	Provider            string   `json:"provider"`
	ID                  string   `json:"id"`
	Name                string   `json:"name"`
	ContextLength       int64    `json:"context_length,omitempty"`
	InputModalities     []string `json:"input_modalities,omitempty"`
	OutputModalities    []string `json:"output_modalities,omitempty"`
	SupportedParameters []string `json:"supported_parameters,omitempty"`
	Pricing             Pricing  `json:"pricing"`
}

// Pricing is USD per token, as decimal strings exactly as the provider reports
// them, so no precision is lost in transit.
type Pricing struct {
	Prompt     string `json:"prompt,omitempty"`
	Completion string `json:"completion,omitempty"`
}

// ModelRef addresses one model at one provider: "<provider>:<model>".
type ModelRef struct {
	Provider string
	Model    string
}

func (r ModelRef) String() string { return r.Provider + ":" + r.Model }

// ParseModelRef splits "<provider>:<model>". The text before the first colon
// is a provider only if it looks like one (lowercase letters, digits, '-'),
// because vendor model IDs contain colons themselves, for example
// "meta-llama/llama-3-8b:free". Anything else uses defaultProvider.
func ParseModelRef(value, defaultProvider string) (ModelRef, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return ModelRef{}, invalid("model is required")
	}
	ref := ModelRef{Provider: defaultProvider, Model: value}
	if prefix, model, found := strings.Cut(value, ":"); found && validProviderName(prefix) {
		if strings.TrimSpace(model) == "" {
			return ModelRef{}, invalid("model is required after the provider prefix")
		}
		ref = ModelRef{Provider: prefix, Model: model}
	}
	if !modelID.MatchString(ref.Model) {
		return ModelRef{}, invalid("model is not a valid model ID")
	}
	if ref.Provider == "" {
		return ModelRef{}, invalid("model must name a provider, for example openrouter:%s", value)
	}
	return ref, nil
}

// modelID is the vocabulary of vendor model IDs, for example
// "~anthropic/claude-sonnet-latest" or "meta-llama/llama-3-8b:free". Checking
// it here, where every alias, fallback, and request is parsed, keeps control
// bytes and unbounded strings out of provider calls and the ledger.
var modelID = regexp.MustCompile(`^[A-Za-z0-9._~:/@+-]{1,200}$`)

// validProviderName is the registry naming rule, shared with ParseModelRef.
func validProviderName(name string) bool {
	if name == "" || len(name) > 32 {
		return false
	}
	for i, r := range name {
		switch {
		case r >= 'a' && r <= 'z':
		case i > 0 && (r >= '0' && r <= '9' || r == '-'):
		default:
			return false
		}
	}
	return true
}
