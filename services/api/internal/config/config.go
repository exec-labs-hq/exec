// Package config reads and validates runtime settings for the Exec API.
package config

import (
	"errors"
	"os"
	"strings"
)

type Auth struct {
	ClerkSecretKey, ClerkWebhookSigningSecret string
	ClerkAuthorizedParties                    []string
}

type Inference struct {
	// Realtime speech-to-speech (feature 2026-07-27). The key stays server-side
	// and is used only to mint ephemeral client secrets.
	OpenAIAPIKey, RealtimeModel, RealtimeVoice   string
	RealtimeAllowedModels, RealtimeAllowedVoices []string
}

type Config struct {
	Addr, DatabaseURL, Env, DiagnosticsDirectory, DiagnosticsLevel, LogLevel string
	Auth                                                                     Auth
	Inference                                                                Inference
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
	return Config{Addr: addr, DatabaseURL: os.Getenv("DATABASE_URL"), Env: env,
		DiagnosticsDirectory: os.Getenv("EXEC_DIAGNOSTICS_DIR"),
		DiagnosticsLevel:     stringValue("EXEC_DIAGNOSTIC_LEVEL", "info"),
		LogLevel:             stringValue("EXEC_LOG_LEVEL", "info"),
		Inference: Inference{
			OpenAIAPIKey:          os.Getenv("OPENAI_API_KEY"),
			RealtimeModel:         stringValue("EXEC_REALTIME_MODEL", "gpt-realtime"),
			RealtimeVoice:         stringValue("EXEC_REALTIME_VOICE", "ash"),
			RealtimeAllowedModels: csvValue("EXEC_REALTIME_ALLOWED_MODELS", stringValue("EXEC_REALTIME_MODEL", "gpt-realtime")),
			RealtimeAllowedVoices: csvValue("EXEC_REALTIME_ALLOWED_VOICES", stringValue("EXEC_REALTIME_VOICE", "ash")),
		}, Auth: Auth{
			ClerkSecretKey:            os.Getenv("CLERK_SECRET_KEY"),
			ClerkWebhookSigningSecret: os.Getenv("CLERK_WEBHOOK_SIGNING_SECRET"),
			ClerkAuthorizedParties:    csvValue("CLERK_AUTHORIZED_PARTIES", "tauri://localhost,http://tauri.localhost,http://localhost:5173"),
		}}
}

func stringValue(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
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
