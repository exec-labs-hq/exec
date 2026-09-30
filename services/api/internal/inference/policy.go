package inference

import (
	"fmt"
	"strings"
)

// Policy is the server-owned model admission rule. Clients may name any model,
// but only aliases and allowlisted references are ever sent to a provider, so
// no caller can spend the server key on a model the operator did not approve.
type Policy struct {
	// DefaultProvider is used for references without a provider prefix.
	DefaultProvider string
	// Aliases map stable client-facing names ("fast", "decide") to references.
	// Moving an alias to another model or provider needs no client change.
	Aliases map[string]string
	// Allowed are patterns on full references. A trailing '*' matches any
	// suffix, for example "openrouter:anthropic/*".
	Allowed []string
	// MaxOutputTokens caps the output of one chat call, and is sent as
	// max_tokens when the caller names none, so no single call can run to a
	// model's full output length on the server key. Zero means no cap.
	MaxOutputTokens int64
}

// outputTokens applies MaxOutputTokens to a request's max_tokens.
func (p Policy) outputTokens(requested *int64) *int64 {
	if p.MaxOutputTokens <= 0 || (requested != nil && *requested <= p.MaxOutputTokens) {
		return requested
	}
	capped := p.MaxOutputTokens
	return &capped
}

// Resolve turns what a client sent into an admitted model reference.
func (p Policy) Resolve(requested string) (ModelRef, error) {
	requested = strings.TrimSpace(requested)
	if target, ok := p.Aliases[requested]; ok {
		requested = target
	}
	ref, err := ParseModelRef(requested, p.DefaultProvider)
	if err != nil {
		return ModelRef{}, err
	}
	if !p.Allows(ref) {
		return ModelRef{}, &Error{Kind: KindModelNotAllowed, Detail: "that model is not available on this server"}
	}
	return ref, nil
}

// Allows reports whether a reference matches the allowlist. A leading '~' on
// the model (a vendor "latest" alias such as "~anthropic/claude-sonnet-latest")
// is ignored for matching, so a pattern for an author family also admits that
// family's moving alias.
func (p Policy) Allows(ref ModelRef) bool {
	candidate := ModelRef{Provider: ref.Provider, Model: strings.TrimPrefix(ref.Model, "~")}.String()
	for _, pattern := range p.Allowed {
		if prefix, wildcard := strings.CutSuffix(pattern, "*"); wildcard {
			if strings.HasPrefix(candidate, prefix) {
				return true
			}
			continue
		}
		if candidate == pattern || ref.String() == pattern {
			return true
		}
	}
	return false
}

// AliasTargets returns a copy of the alias table for clients to display.
func (p Policy) AliasTargets() map[string]string {
	out := make(map[string]string, len(p.Aliases))
	for alias, target := range p.Aliases {
		out[alias] = target
	}
	return out
}

// validate fails fast at startup on a policy that could never work, instead of
// failing every request later.
func (p Policy) validate(registry *Registry) error {
	if p.DefaultProvider != "" {
		if _, ok := registry.Lookup(p.DefaultProvider); !ok {
			return fmt.Errorf("default provider %q is not registered", p.DefaultProvider)
		}
	}
	if len(p.Allowed) == 0 {
		return fmt.Errorf("model allowlist is empty")
	}
	for alias, target := range p.Aliases {
		if alias == "" || strings.ContainsAny(alias, ":/~ ") {
			return fmt.Errorf("alias %q must be a plain name", alias)
		}
		ref, err := p.Resolve(target)
		if err != nil {
			return fmt.Errorf("alias %q -> %q: %w", alias, target, err)
		}
		if _, ok := registry.Lookup(ref.Provider); !ok {
			return fmt.Errorf("alias %q uses provider %q, which is not registered", alias, ref.Provider)
		}
	}
	return nil
}
