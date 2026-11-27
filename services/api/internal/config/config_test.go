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

func TestInferenceGatewayConfiguration(t *testing.T) {
	t.Setenv("OPENROUTER_API_KEY", "")
	t.Setenv("EXEC_INFERENCE_ALIASES", "")
	cfg := Load()
	if cfg.Inference.Gateway.Enabled() {
		t.Fatal("gateway must stay off without provider credentials")
	}
	if got := cfg.Inference.Gateway.Aliases["decide"]; got != "openrouter:typesafe/jev-1.13" {
		t.Fatalf("default decide alias = %q", got)
	}

	t.Setenv("OPENROUTER_API_KEY", "sk-or-test")
	t.Setenv("EXEC_INFERENCE_ALIASES", " fast = openrouter:anthropic/haiku , decide=openrouter:typesafe/jev-1.13")
	t.Setenv("EXEC_INFERENCE_ALLOWED_MODELS", "openrouter:anthropic/*")
	cfg = Load()
	gateway := cfg.Inference.Gateway
	if !gateway.Enabled() || gateway.Aliases["fast"] != "openrouter:anthropic/haiku" || len(gateway.AllowedModels) != 1 {
		t.Fatalf("gateway config = %+v", gateway)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("valid inference config rejected: %v", err)
	}

	t.Setenv("EXEC_INFERENCE_ALIASES", "fast=openrouter:anthropic/haiku,broken")
	if err := Load().Validate(); err == nil {
		t.Fatal("a malformed alias must stop startup, not be dropped silently")
	}
}

func TestInferenceLimitsConfiguration(t *testing.T) {
	for _, key := range []string{"EXEC_INFERENCE_MAX_CONCURRENT_PER_USER", "EXEC_INFERENCE_MAX_REQUESTS_PER_MINUTE",
		"EXEC_INFERENCE_DAILY_BUDGET_USD", "EXEC_INFERENCE_MAX_OUTPUT_TOKENS", "EXEC_INFERENCE_ALIASES"} {
		t.Setenv(key, "")
	}
	g := Load().Inference.Gateway
	if g.MaxConcurrentPerUser != 4 || g.MaxRequestsPerMinute != 30 || g.DailyBudgetUSD != "5" || g.MaxOutputTokens != 8192 {
		t.Fatalf("default limits = %+v; the server key must be bounded by default", g)
	}
	t.Setenv("EXEC_INFERENCE_DAILY_BUDGET_USD", "0.00")
	t.Setenv("EXEC_INFERENCE_MAX_CONCURRENT_PER_USER", "0")
	if g := Load().Inference.Gateway; g.DailyBudgetUSD != "" || g.MaxConcurrentPerUser != 0 {
		t.Fatalf("zero must disable a limit: %+v", g)
	}
	for key, bad := range map[string]string{
		"EXEC_INFERENCE_DAILY_BUDGET_USD":        "five",
		"EXEC_INFERENCE_MAX_REQUESTS_PER_MINUTE": "-1",
		"EXEC_INFERENCE_MAX_OUTPUT_TOKENS":       "8k",
	} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, bad)
			if err := Load().Validate(); err == nil {
				t.Fatalf("%s=%q must stop startup", key, bad)
			}
		})
	}
}

func TestMetricsAddressMustBeHostAndPort(t *testing.T) {
	for _, addr := range []string{"", "127.0.0.1:9464", ":9464", "[::1]:9464"} {
		if err := (Config{Env: "development", MetricsAddr: addr}).Validate(); err != nil {
			t.Errorf("%q refused: %v", addr, err)
		}
	}
	for _, addr := range []string{"9464", "localhost", "127.0.0.1:", "http://127.0.0.1:9464"} {
		if err := (Config{Env: "development", MetricsAddr: addr}).Validate(); err == nil {
			t.Errorf("%q accepted", addr)
		}
	}
}
