// Package config reads and validates runtime settings for the Exec API.
package config

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"time"
)

type Auth struct {
	PublicURL, AppCallbackURL, GoogleClientID, GoogleClientSecret, GoogleRedirectURL string
	JWTSecret, CookieHashKey, CookieBlockKey                                         string
	AccessTTL, RefreshTTL, AbsoluteTTL                                               time.Duration
}

type Inference struct {
	BifrostBaseURL, PricingFile                                          string
	DeepgramAPIKey, DeepgramModel, DeepgramLanguage                      string
	DeepgramEndpointingMS                                                int
	DeepgramMIPOptOut                                                    bool
	CartesiaAPIKey, CartesiaModelID, CartesiaVoiceID, CartesiaAPIVersion string
}

type Config struct {
	Addr, DatabaseURL, Env string
	Auth                   Auth
	Inference              Inference
}

func Load() Config {
	addr := os.Getenv("ADDR")
	if addr == "" {
		if p := os.Getenv("PORT"); p != "" {
			addr = ":" + p
		} else {
			addr = ":8080"
		}
	}
	env := os.Getenv("ENV")
	if env == "" {
		env = "development"
	}
	bifrostBaseURL := os.Getenv("BIFROST_BASE_URL")
	if bifrostBaseURL == "" {
		bifrostBaseURL = "http://127.0.0.1:8081"
	}
	return Config{Addr: addr, DatabaseURL: os.Getenv("DATABASE_URL"), Env: env, Inference: Inference{
		BifrostBaseURL: bifrostBaseURL, PricingFile: stringValue("DIRECT_PRICING_FILE", "pricing.json"),
		DeepgramAPIKey: os.Getenv("DEEPGRAM_API_KEY"), DeepgramModel: stringValue("DEEPGRAM_MODEL", "nova-3"),
		DeepgramLanguage: stringValue("DEEPGRAM_LANGUAGE", "en"), DeepgramEndpointingMS: intValue("DEEPGRAM_ENDPOINTING_MS", 300),
		DeepgramMIPOptOut: boolValue("DEEPGRAM_MIP_OPT_OUT", true),
		CartesiaAPIKey:    os.Getenv("CARTESIA_API_KEY"), CartesiaModelID: stringValue("CARTESIA_MODEL_ID", "sonic-3.5"),
		CartesiaVoiceID:    stringValue("CARTESIA_VOICE_ID", "47c38ca4-5f35-497b-b1a3-415245fb35e1"),
		CartesiaAPIVersion: stringValue("CARTESIA_API_VERSION", "2026-03-01"),
	}, Auth: Auth{
		PublicURL: os.Getenv("EXEC_PUBLIC_URL"), AppCallbackURL: os.Getenv("EXEC_APP_AUTH_CALLBACK_URL"),
		GoogleClientID: os.Getenv("GOOGLE_CLIENT_ID"), GoogleClientSecret: os.Getenv("GOOGLE_CLIENT_SECRET"),
		GoogleRedirectURL: os.Getenv("GOOGLE_REDIRECT_URL"), JWTSecret: os.Getenv("EXEC_AUTH_JWT_SECRET"),
		CookieHashKey: os.Getenv("EXEC_AUTH_COOKIE_HASH_KEY"), CookieBlockKey: os.Getenv("EXEC_AUTH_COOKIE_BLOCK_KEY"),
		AccessTTL: duration("EXEC_ACCESS_TOKEN_TTL", 15*time.Minute), RefreshTTL: duration("EXEC_REFRESH_TOKEN_TTL", 30*24*time.Hour),
		AbsoluteTTL: duration("EXEC_ABSOLUTE_SESSION_TTL", 90*24*time.Hour),
	}}
}

func stringValue(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
func intValue(key string, fallback int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	var n int
	if _, err := fmt.Sscanf(v, "%d", &n); err != nil {
		return -1
	}
	return n
}
func boolValue(key string, fallback bool) bool {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	return v == "1" || v == "true"
}

func duration(key string, fallback time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return -1
	}
	return d
}

func (c Config) AuthConfigured() bool { return c.Auth.GoogleClientID != "" }

func (c Config) Validate() error {
	if c.Env != "development" && !c.AuthConfigured() {
		return errors.New("authentication configuration is required")
	}
	if !c.AuthConfigured() {
		return nil
	}
	if c.DatabaseURL == "" {
		return errors.New("DATABASE_URL is required when authentication is enabled")
	}
	bifrost, err := url.Parse(c.Inference.BifrostBaseURL)
	if err != nil || bifrost.Scheme == "" || bifrost.Host == "" {
		return errors.New("BIFROST_BASE_URL is invalid")
	}
	pairs := map[string]string{"EXEC_PUBLIC_URL": c.Auth.PublicURL, "EXEC_APP_AUTH_CALLBACK_URL": c.Auth.AppCallbackURL, "GOOGLE_CLIENT_SECRET": c.Auth.GoogleClientSecret, "GOOGLE_REDIRECT_URL": c.Auth.GoogleRedirectURL, "EXEC_AUTH_JWT_SECRET": c.Auth.JWTSecret, "EXEC_AUTH_COOKIE_HASH_KEY": c.Auth.CookieHashKey, "EXEC_AUTH_COOKIE_BLOCK_KEY": c.Auth.CookieBlockKey}
	for k, v := range pairs {
		if v == "" {
			return fmt.Errorf("%s is required", k)
		}
	}
	if len(c.Auth.JWTSecret) < 32 || len(c.Auth.CookieHashKey) < 32 || len(c.Auth.CookieBlockKey) != 32 {
		return errors.New("auth secrets are too short (cookie block key must be exactly 32 bytes)")
	}
	public, err := url.Parse(c.Auth.PublicURL)
	if err != nil || public.Host == "" {
		return errors.New("EXEC_PUBLIC_URL is invalid")
	}
	redirect, err := url.Parse(c.Auth.GoogleRedirectURL)
	if err != nil || redirect.String() != c.Auth.PublicURL+"/v1/auth/google/callback" {
		return errors.New("GOOGLE_REDIRECT_URL must equal EXEC_PUBLIC_URL plus /v1/auth/google/callback")
	}
	if !validAppCallback(c.Auth.AppCallbackURL, c.Env) {
		return errors.New("EXEC_APP_AUTH_CALLBACK_URL must be exec://auth/complete (or the fixed loopback callback in development)")
	}
	if c.Env != "development" && (public.Scheme != "https" || redirect.Scheme != "https") {
		return errors.New("production auth URLs must use HTTPS")
	}
	if c.Inference.DeepgramEndpointingMS < 0 || c.Inference.DeepgramEndpointingMS > 5000 {
		return errors.New("DEEPGRAM_ENDPOINTING_MS is invalid")
	}
	if c.Auth.AccessTTL <= 0 || c.Auth.AccessTTL > 15*time.Minute || c.Auth.RefreshTTL <= 0 || c.Auth.RefreshTTL > 30*24*time.Hour || c.Auth.AbsoluteTTL <= 0 || c.Auth.AbsoluteTTL > 90*24*time.Hour {
		return errors.New("token TTL exceeds policy")
	}
	return nil
}

func validAppCallback(raw, environment string) bool {
	app, err := url.Parse(raw)
	if err != nil {
		return false
	}
	productionCallback := app.Scheme == "exec" && app.Host == "auth" && app.Path == "/complete" && app.RawQuery == "" && app.Fragment == ""
	developmentCallback := environment == "development" && app.String() == "http://127.0.0.1:47821/auth/complete"
	return productionCallback || developmentCallback
}
