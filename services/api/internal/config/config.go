// Package config reads and validates runtime settings for the Exec API.
package config

import (
	"errors"
	"net"
	"net/netip"
	"os"
	"regexp"
	"strconv"
	"strings"
)

type Auth struct {
	ClerkSecretKey, ClerkWebhookSigningSecret string
	ClerkAuthorizedParties                    []string
}

type Inference struct {
	// Voice uses Gemini 4 Live; this credential is never sent to the desktop.
	GeminiAPIKey string
	// LiveModel empty means the Gemini relay default. LiveAllowedVoices is a server allowlist.
	LiveModel         string
	LiveAllowedVoices []string
	Gateway           Gateway
}

// Gateway configures the server-side inference gateway (internal/inference).
// It is enabled when at least one provider has credentials.
type Gateway struct {
	OpenRouter OpenRouter
	// DefaultProvider serves model references without a provider prefix.
	DefaultProvider string
	// Aliases map client-facing names to "<provider>:<model>" references.
	Aliases map[string]string
	// AllowedModels are reference patterns; a trailing '*' matches a suffix.
	AllowedModels []string
	// Per-user spend controls on the server key; zero disables each one.
	MaxConcurrentPerUser, MaxRequestsPerMinute int
	// DailyBudgetUSD is a decimal string, for example "5"; "0" disables it.
	DailyBudgetUSD string
	// MaxOutputTokens caps max_tokens on every chat call.
	MaxOutputTokens int64
	// MediaBlobStore keeps generated image bytes outside the idempotency record
	// (EXEC_MEDIA_BLOB_STORE=1). Off until every instance can read the manifest form.
	MediaBlobStore bool
	// aliasErrors and limitErrors hold malformed entries for Validate to report.
	aliasErrors, limitErrors []string
}

// OpenRouter holds the OpenRouter provider settings. The key is server-only.
type OpenRouter struct {
	APIKey, BaseURL, AppURL, AppTitle string
}

// Enabled reports whether any inference provider is configured.
func (g Gateway) Enabled() bool { return g.OpenRouter.APIKey != "" }

const (
	defaultInferenceAliases = "fast=openrouter:~anthropic/claude-haiku-latest," +
		"smart=openrouter:~anthropic/claude-sonnet-latest," +
		"decide=openrouter:typesafe/jev-1.13"
	// Model families, not whole vendors: every alias target plus the general
	// chat families, excluding vendor lines priced far above them.
	defaultInferenceAllowedModels = "openrouter:anthropic/claude-*,openrouter:openai/gpt-*," +
		"openrouter:google/gemini-*,openrouter:typesafe/*," +
		"openrouter:bytedance-seed/seedream-5-0-pro,openrouter:black-forest-labs/flux-3-image," +
		"openrouter:qwen/qwen-image-3-pro," +
		// Curated audio: music and sound effects, the featured voices, and captions.
		"openrouter:google/lyria-*,openrouter:fish-audio/s2.1-pro,openrouter:heygen/heygen-voice-1-turbo," +
		"openrouter:elevenlabs/eleven-v4-turbo,openrouter:openai/whisper-large-v3,openrouter:elevenlabs/scribe-v2"
)

type Config struct {
	Addr, DatabaseURL, Env, DiagnosticsDirectory, DiagnosticsLevel, LogLevel string
	// MetricsAddr is the internal address serving /metrics for Prometheus. Empty
	// serves none. The endpoint is unauthenticated: bind a private interface.
	MetricsAddr string
	// OSSMode bypasses Clerk authentication and enables local runtime provider configuration.
	OSSMode   bool
	Auth      Auth
	Inference Inference
}

func Load() Config {
	ossMode := boolFlag("EXEC_OSS_MODE")
	addr := strings.TrimSpace(os.Getenv("EXEC_API_LISTEN_ADDR"))
	if addr == "" {
		addr = strings.TrimSpace(os.Getenv("ADDR"))
	}
	if addr == "" {
		port := strings.TrimSpace(os.Getenv("PORT"))
		if port == "" {
			port = "8080"
		}
		if ossMode {
			addr = "127.0.0.1:" + port
		} else {
			addr = ":" + port
		}
	}
	env := os.Getenv("ENV")
	if env == "" {
		env = "development"
	}
	return Config{Addr: addr, DatabaseURL: os.Getenv("DATABASE_URL"), Env: env,
		DiagnosticsDirectory: os.Getenv("EXEC_DIAGNOSTICS_DIR"),
		DiagnosticsLevel:     stringValue("EXEC_DIAGNOSTIC_LEVEL", "info"),
		LogLevel:             stringValue("EXEC_LOG_LEVEL", "info"),
		MetricsAddr:          os.Getenv("EXEC_METRICS_ADDR"),
		OSSMode:              ossMode,
		Inference: Inference{
			GeminiAPIKey:      stringValue("GOOGLE_GEMINI_API_KEY", stringValue("GEMINI_API_KEY", os.Getenv("GOOGLE_API_KEY"))),
			LiveModel:         os.Getenv("EXEC_LIVE_MODEL"),
			LiveAllowedVoices: csvValue("EXEC_LIVE_ALLOWED_VOICES", ""),
			Gateway:           loadGateway(),
		}, Auth: Auth{
			ClerkSecretKey:            os.Getenv("CLERK_SECRET_KEY"),
			ClerkWebhookSigningSecret: os.Getenv("CLERK_WEBHOOK_SIGNING_SECRET"),
			ClerkAuthorizedParties:    csvValue("CLERK_AUTHORIZED_PARTIES", defaultAuthorizedParties(env)),
		}}
}

// defaultAuthorizedParties lists the origins that may carry a Clerk token when
// CLERK_AUTHORIZED_PARTIES is unset. The Vite dev origin is trusted only in
// development, so a production deploy never accepts tokens minted for it.
func defaultAuthorizedParties(env string) string {
	const packaged = "tauri://localhost,http://tauri.localhost"
	if env == "development" {
		return packaged + ",http://localhost:5173"
	}
	return packaged
}

func loadGateway() Gateway {
	aliases, aliasErrors := mapValue("EXEC_INFERENCE_ALIASES", defaultInferenceAliases)
	var limitErrors []string
	number := func(key string, fallback int64) int64 {
		value, err := strconv.ParseInt(stringValue(key, strconv.FormatInt(fallback, 10)), 10, 64)
		if err != nil || value < 0 {
			limitErrors = append(limitErrors, key)
			return 0
		}
		return value
	}
	budget := stringValue("EXEC_INFERENCE_DAILY_BUDGET_USD", "5")
	if !usdAmount.MatchString(budget) {
		limitErrors = append(limitErrors, "EXEC_INFERENCE_DAILY_BUDGET_USD")
	}
	if strings.Trim(budget, "0.") == "" {
		budget = "" // zero disables the budget
	}
	return Gateway{
		MaxConcurrentPerUser: int(number("EXEC_INFERENCE_MAX_CONCURRENT_PER_USER", 4)),
		MaxRequestsPerMinute: int(number("EXEC_INFERENCE_MAX_REQUESTS_PER_MINUTE", 30)),
		DailyBudgetUSD:       budget,
		MaxOutputTokens:      number("EXEC_INFERENCE_MAX_OUTPUT_TOKENS", 8192),
		MediaBlobStore:       number("EXEC_MEDIA_BLOB_STORE", 0) == 1,
		limitErrors:          limitErrors,
		OpenRouter: OpenRouter{
			APIKey:   os.Getenv("OPENROUTER_API_KEY"),
			BaseURL:  os.Getenv("OPENROUTER_BASE_URL"),
			AppURL:   os.Getenv("OPENROUTER_APP_URL"),
			AppTitle: stringValue("OPENROUTER_APP_TITLE", "Exec"),
		},
		DefaultProvider: stringValue("EXEC_INFERENCE_DEFAULT_PROVIDER", "openrouter"),
		Aliases:         aliases,
		AllowedModels:   csvValue("EXEC_INFERENCE_ALLOWED_MODELS", defaultInferenceAllowedModels),
		aliasErrors:     aliasErrors,
	}
}

// usdAmount is a budget the ledger can compare exactly: numeric(24,12).
var usdAmount = regexp.MustCompile(`^[0-9]{1,12}(\.[0-9]{1,12})?$`)

// mapValue parses "name=value,name=value". Malformed entries are returned
// separately so Validate can refuse to start instead of silently dropping them.
func mapValue(key, fallback string) (map[string]string, []string) {
	out := map[string]string{}
	var malformed []string
	for _, entry := range csvValue(key, fallback) {
		name, value, found := strings.Cut(entry, "=")
		name, value = strings.TrimSpace(name), strings.TrimSpace(value)
		if !found || name == "" || value == "" {
			malformed = append(malformed, entry)
			continue
		}
		out[name] = value
	}
	return out, malformed
}

func stringValue(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func boolFlag(key string) bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true":
		return true
	default:
		return false
	}
}

func csvValue(key, fallback string) []string {
	value := stringValue(key, fallback)
	parts := strings.Split(value, ",")
	items := make([]string, 0, len(parts))
	for _, part := range parts {
		if item := strings.TrimSpace(part); item != "" {
			items = append(items, item)
		}
	}
	return items
}

func (c Config) AuthConfigured() bool { return c.Auth.ClerkSecretKey != "" }

func (c Config) Validate() error {
	if c.Addr != "" {
		host, portStr, err := net.SplitHostPort(c.Addr)
		if err != nil || portStr == "" {
			return errors.New("listen address must be host:port")
		}
		port, err := strconv.Atoi(portStr)
		if err != nil || port < 0 || port > 65535 {
			return errors.New("listen port must be between 0 and 65535")
		}
		if port == 0 && !c.OSSMode && !isLoopbackHost(host) {
			return errors.New("ephemeral port 0 requires EXEC_OSS_MODE or a loopback listen address")
		}
	}
	if c.MetricsAddr != "" {
		host, port, err := net.SplitHostPort(c.MetricsAddr)
		if err != nil || port == "" {
			return errors.New("EXEC_METRICS_ADDR must be host:port, for example 127.0.0.1:9464")
		}
		// The endpoint has no authentication, so outside development it must be
		// bound to a named interface rather than every interface.
		if c.Env != "development" && (host == "" || net.ParseIP(host).IsUnspecified()) {
			return errors.New("EXEC_METRICS_ADDR must name a private interface, for example 127.0.0.1:9464")
		}
	}
	if len(c.Inference.Gateway.aliasErrors) > 0 {
		return errors.New("EXEC_INFERENCE_ALIASES has malformed entries; use name=provider:model")
	}
	if errs := c.Inference.Gateway.limitErrors; len(errs) > 0 {
		return errors.New("inference limits are malformed (use non-negative numbers): " + strings.Join(errs, ", "))
	}
	if c.OSSMode {
		return nil
	}
	if c.Env != "development" && !c.AuthConfigured() {
		return errors.New("authentication configuration is required")
	}
	if !c.AuthConfigured() {
		return nil
	}
	if c.DatabaseURL == "" {
		return errors.New("DATABASE_URL is required when authentication is enabled")
	}
	if c.Env != "development" && c.Auth.ClerkWebhookSigningSecret == "" {
		return errors.New("CLERK_WEBHOOK_SIGNING_SECRET is required when authentication is enabled")
	}
	return nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	if zone := strings.IndexByte(host, '%'); zone >= 0 {
		host = host[:zone]
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return false
	}
	addr = addr.Unmap()
	return addr == netip.MustParseAddr("127.0.0.1") || addr == netip.IPv6Loopback()
}
