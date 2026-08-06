package config

import "testing"

func TestClerkConfigurationRequiresWebhookSecret(t *testing.T) {
	t.Parallel()
	cfg := Config{Env: "production", DatabaseURL: "postgres://local", Auth: Auth{ClerkSecretKey: "test-clerk-secret"}}
	if err := cfg.Validate(); err == nil {
		t.Fatal("expected missing webhook secret to fail validation")
	}
	cfg.Auth.ClerkWebhookSigningSecret = "whsec_value"
	if err := cfg.Validate(); err != nil {
		t.Fatalf("valid Clerk configuration rejected: %v", err)
	}
}
