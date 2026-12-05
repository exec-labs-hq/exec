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

func TestOSSModeConfigurationAndValidation(t *testing.T) {
	t.Setenv("ADDR", "")
	t.Setenv("PORT", "")
	for _, raw := range []string{"", "0", "false", "FALSE", "  false ", "no", "random"} {
		t.Setenv("EXEC_OSS_MODE", raw)
		cfg := Load()
		if cfg.OSSMode {
			t.Fatalf("EXEC_OSS_MODE=%q enabled OSSMode unexpectedly", raw)
		}
		if cfg.Addr != ":8080" {
			t.Fatalf("commercial default Addr = %q, want :8080", cfg.Addr)
		}
	}
	for _, raw := range []string{"1", "true", "TRUE", "  True \n", "\t1 "} {
		t.Setenv("EXEC_OSS_MODE", raw)
		cfg := Load()
		if !cfg.OSSMode {
			t.Fatalf("EXEC_OSS_MODE=%q did not enable OSSMode", raw)
		}
		if cfg.Addr != "127.0.0.1:8080" {
			t.Fatalf("OSS default Addr = %q, want 127.0.0.1:8080", cfg.Addr)
		}
		if cfg.AuthConfigured() {
			t.Fatal("AuthConfigured must remain tied to ClerkSecretKey")
		}
	}
	t.Setenv("EXEC_OSS_MODE", "true")
	t.Setenv("PORT", "9091")
	if got := Load().Addr; got != "127.0.0.1:9091" {
		t.Fatalf("OSS PORT Addr = %q, want 127.0.0.1:9091", got)
	}
	t.Setenv("EXEC_OSS_MODE", "false")
	if got := Load().Addr; got != ":9091" {
		t.Fatalf("commercial PORT Addr = %q, want :9091", got)
	}
	t.Setenv("EXEC_OSS_MODE", "true")
	t.Setenv("ADDR", "0.0.0.0:8085")
	if got := Load().Addr; got != "0.0.0.0:8085" {
		t.Fatalf("explicit ADDR override = %q, want 0.0.0.0:8085", got)
	}
	t.Setenv("ADDR", "")
	t.Setenv("PORT", "")

	prodCommercial := Config{Env: "production", OSSMode: false}
	if err := prodCommercial.Validate(); err == nil {
		t.Fatal("commercial production without CLERK_SECRET_KEY must fail validation")
	}

	prodOSS := Config{Env: "production", OSSMode: true}
	if err := prodOSS.Validate(); err != nil {
		t.Fatalf("OSS production without Clerk keys rejected: %v", err)
	}

	t.Setenv("EXEC_OSS_MODE", "true")
	t.Setenv("EXEC_INFERENCE_ALIASES", "broken")
	if err := Load().Validate(); err == nil {
		t.Fatal("OSSMode must still reject malformed inference aliases")
	}
	t.Setenv("EXEC_INFERENCE_ALIASES", "")
	t.Setenv("EXEC_INFERENCE_DAILY_BUDGET_USD", "not-a-number")
	if err := Load().Validate(); err == nil {
		t.Fatal("OSSMode must still reject malformed inference budgets")
	}
	t.Setenv("EXEC_INFERENCE_DAILY_BUDGET_USD", "")
	if err := (Config{Env: "production", OSSMode: true, MetricsAddr: "bad-addr"}).Validate(); err == nil {
		t.Fatal("OSSMode must still reject malformed EXEC_METRICS_ADDR")
	}
}

func TestListenAddrOverrideAndEphemeralPortValidation(t *testing.T) {
	t.Setenv("EXEC_API_LISTEN_ADDR", "127.0.0.1:0")
	t.Setenv("ADDR", "0.0.0.0:8080")
	t.Setenv("PORT", "9000")
	t.Setenv("EXEC_OSS_MODE", "false")
	cfg := Load()
	if cfg.Addr != "127.0.0.1:0" {
		t.Fatalf("EXEC_API_LISTEN_ADDR precedence failed: got %q, want 127.0.0.1:0", cfg.Addr)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("loopback ephemeral port should pass Validate: %v", err)
	}

	t.Setenv("EXEC_API_LISTEN_ADDR", "")
	t.Setenv("ADDR", "")
	t.Setenv("PORT", "0")
	t.Setenv("EXEC_OSS_MODE", "true")
	if err := Load().Validate(); err != nil {
		t.Fatalf("OSSMode PORT=0 should pass Validate: %v", err)
	}

	t.Setenv("EXEC_OSS_MODE", "false")
	if err := Load().Validate(); err == nil {
		t.Fatal("commercial non-loopback PORT=0 must fail Validate")
	}
	t.Setenv("EXEC_API_LISTEN_ADDR", "0.0.0.0:0")
	if err := Load().Validate(); err == nil {
		t.Fatal("commercial 0.0.0.0:0 must fail Validate")
	}
}

func TestMetricsAddressOutsideDevelopmentMustNameAnInterface(t *testing.T) {
	t.Parallel()
	for _, addr := range []string{":9464", "0.0.0.0:9464", "[::]:9464"} {
		if err := (Config{Env: "production", OSSMode: true, MetricsAddr: addr}).Validate(); err == nil {
			t.Errorf("%q accepted in production", addr)
		}
	}
	for _, addr := range []string{"127.0.0.1:9464", "10.0.0.5:9464", "[::1]:9464"} {
		if err := (Config{Env: "production", OSSMode: true, MetricsAddr: addr}).Validate(); err != nil {
			t.Errorf("%q refused in production: %v", addr, err)
		}
	}
}

func TestClerkAuthorizedPartiesDefaultsExcludeDevOriginOutsideDevelopment(t *testing.T) {
	const devOrigin = "http://localhost:5173"
	has := func(parties []string) bool {
		for _, party := range parties {
			if party == devOrigin {
				return true
			}
		}
		return false
	}
	t.Setenv("CLERK_AUTHORIZED_PARTIES", "")
	t.Setenv("ENV", "production")
	if has(Load().Auth.ClerkAuthorizedParties) {
		t.Error("production default must not trust the Vite dev origin")
	}
	t.Setenv("ENV", "development")
	if !has(Load().Auth.ClerkAuthorizedParties) {
		t.Error("development default must keep the Vite dev origin")
	}
	t.Setenv("ENV", "production")
	t.Setenv("CLERK_AUTHORIZED_PARTIES", "https://app.example.com")
	if got := Load().Auth.ClerkAuthorizedParties; len(got) != 1 || got[0] != "https://app.example.com" {
		t.Errorf("explicit value must win, got %v", got)
	}
}
