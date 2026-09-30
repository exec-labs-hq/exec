package inference

import (
	"errors"
	"strings"
	"testing"
)

func testPolicy() Policy {
	return Policy{
		DefaultProvider: "openrouter",
		Aliases: map[string]string{
			"decide": "openrouter:typesafe/jev-1.13",
			"smart":  "openrouter:~anthropic/claude-sonnet-latest",
		},
		Allowed: []string{"openrouter:anthropic/*", "openrouter:typesafe/*", "anthropic:claude-exact"},
	}
}

func TestParseModelRef(t *testing.T) {
	t.Parallel()
	cases := []struct {
		in, provider, model string
	}{
		{"openrouter:anthropic/claude-sonnet-4.5", "openrouter", "anthropic/claude-sonnet-4.5"},
		{"anthropic/claude-sonnet-4.5", "openrouter", "anthropic/claude-sonnet-4.5"},
		// Vendor IDs carry colons; a prefix with '/' or '~' is never a provider.
		{"meta-llama/llama-3-8b:free", "openrouter", "meta-llama/llama-3-8b:free"},
		{"openrouter:meta-llama/llama-3-8b:free", "openrouter", "meta-llama/llama-3-8b:free"},
		{"~openai/gpt-latest", "openrouter", "~openai/gpt-latest"},
		{"  anthropic:claude-exact  ", "anthropic", "claude-exact"},
	}
	for _, c := range cases {
		ref, err := ParseModelRef(c.in, "openrouter")
		if err != nil || ref.Provider != c.provider || ref.Model != c.model {
			t.Errorf("ParseModelRef(%q) = %+v, %v; want %s:%s", c.in, ref, err, c.provider, c.model)
		}
	}
	// Model IDs are an ASCII vocabulary: a control byte, a space, or an
	// unbounded length is never a model, and must never reach the ledger.
	for _, bad := range []string{"", "   ", "openrouter:", "openrouter:anthropic/a\x00b", "anthropic/has space",
		"anthropic/" + strings.Repeat("é", 150), "openrouter:" + strings.Repeat("a", 201)} {
		if _, err := ParseModelRef(bad, "openrouter"); !isKind(err, KindInvalidRequest) {
			t.Errorf("ParseModelRef(%q) error = %v, want invalid_request", bad, err)
		}
	}
	if _, err := ParseModelRef("anthropic/claude", ""); !isKind(err, KindInvalidRequest) {
		t.Errorf("no default provider must require a prefix, got %v", err)
	}
}

func TestPolicyResolve(t *testing.T) {
	t.Parallel()
	policy := testPolicy()
	allowed := map[string]string{
		"decide":                             "openrouter:typesafe/jev-1.13",
		"smart":                              "openrouter:~anthropic/claude-sonnet-latest",
		"anthropic/claude-haiku-4.5":         "openrouter:anthropic/claude-haiku-4.5",
		"openrouter:~anthropic/claude-haiku": "openrouter:~anthropic/claude-haiku",
		"anthropic:claude-exact":             "anthropic:claude-exact",
	}
	for requested, want := range allowed {
		ref, err := policy.Resolve(requested)
		if err != nil || ref.String() != want {
			t.Errorf("Resolve(%q) = %v, %v; want %s", requested, ref, err, want)
		}
	}
	for _, denied := range []string{"openai/gpt-5", "anthropic:claude-other", "openrouter:anthropicx/model", "unknown-alias"} {
		if _, err := policy.Resolve(denied); !isKind(err, KindModelNotAllowed) {
			t.Errorf("Resolve(%q) error = %v, want model_not_allowed", denied, err)
		}
	}
}

func TestPolicyValidateFailsFast(t *testing.T) {
	t.Parallel()
	registry, err := NewRegistry(Provider{Name: "openrouter", Decide: nopDecider{}})
	if err != nil {
		t.Fatal(err)
	}
	// The allowlist names anthropic, which is not registered; that is fine
	// because no alias depends on it.
	if err := testPolicy().validate(registry); err != nil {
		t.Fatalf("valid policy rejected: %v", err)
	}
	cases := map[string]Policy{
		"empty allowlist":        {DefaultProvider: "openrouter"},
		"unregistered default":   {DefaultProvider: "missing", Allowed: []string{"openrouter:*"}},
		"alias not allowed":      {Aliases: map[string]string{"x": "openrouter:openai/gpt"}, Allowed: []string{"openrouter:anthropic/*"}},
		"alias to unregistered":  {Aliases: map[string]string{"x": "anthropic:claude"}, Allowed: []string{"anthropic:*"}},
		"alias looks like a ref": {Aliases: map[string]string{"a/b": "openrouter:anthropic/x"}, Allowed: []string{"openrouter:*"}},
	}
	for name, policy := range cases {
		if err := policy.validate(registry); err == nil {
			t.Errorf("%s: expected a startup error", name)
		}
	}
}

func TestRegistryRejectsBadProviders(t *testing.T) {
	t.Parallel()
	if _, err := NewRegistry(); err == nil {
		t.Error("empty registry accepted")
	}
	if _, err := NewRegistry(Provider{Name: "Bad Name", Decide: nopDecider{}}); err == nil {
		t.Error("invalid provider name accepted")
	}
	if _, err := NewRegistry(Provider{Name: "a", Decide: nopDecider{}}, Provider{Name: "a", Decide: nopDecider{}}); err == nil {
		t.Error("duplicate provider accepted")
	}
	if _, err := NewRegistry(Provider{Name: "empty"}); err == nil {
		t.Error("provider with no capability accepted")
	}
}

func isKind(err error, kind Kind) bool {
	var typed *Error
	return errors.As(err, &typed) && typed.Kind == kind
}
