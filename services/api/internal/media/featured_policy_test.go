package media

import (
	"testing"

	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/inference"
)

// The catalog only lists models the server policy admits. A curated model the default policy refuses
// leaves its settings tab empty and every generation with it fails, so the two lists must agree.
func TestEveryFeaturedModelIsAdmittedByTheDefaultPolicy(t *testing.T) {
	t.Setenv("EXEC_INFERENCE_ALLOWED_MODELS", "")
	policy := inference.Policy{Allowed: config.Load().Inference.Gateway.AllowedModels}
	curated := map[string][]featuredEntry{"image": featured}
	for kind, entries := range featuredByKind {
		curated[string(kind)] = entries
	}
	for kind, entries := range curated {
		for _, entry := range entries {
			ref, err := inference.ParseModelRef(entry.id, "openrouter")
			if err != nil {
				t.Fatalf("%s %s: %v", kind, entry.id, err)
			}
			if !policy.Allows(ref) {
				t.Errorf("%s model %s is featured but refused by the default allowlist", kind, entry.id)
			}
		}
	}
}
