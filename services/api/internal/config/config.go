// Package config reads and validates runtime settings for the Vox API.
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

type Config struct {
	Addr, DatabaseURL, Env string
	Auth                   Auth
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
	return Config{Addr: addr, DatabaseURL: os.Getenv("DATABASE_URL"), Env: env, Auth: Auth{
		PublicURL: os.Getenv("VOX_PUBLIC_URL"), AppCallbackURL: os.Getenv("VOX_APP_AUTH_CALLBACK_URL"),
		GoogleClientID: os.Getenv("GOOGLE_CLIENT_ID"), GoogleClientSecret: os.Getenv("GOOGLE_CLIENT_SECRET"),
		GoogleRedirectURL: os.Getenv("GOOGLE_REDIRECT_URL"), JWTSecret: os.Getenv("VOX_AUTH_JWT_SECRET"),
		CookieHashKey: os.Getenv("VOX_AUTH_COOKIE_HASH_KEY"), CookieBlockKey: os.Getenv("VOX_AUTH_COOKIE_BLOCK_KEY"),
		AccessTTL: duration("VOX_ACCESS_TOKEN_TTL", 15*time.Minute), RefreshTTL: duration("VOX_REFRESH_TOKEN_TTL", 30*24*time.Hour),
		AbsoluteTTL: duration("VOX_ABSOLUTE_SESSION_TTL", 90*24*time.Hour),
	}}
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
	pairs := map[string]string{"VOX_PUBLIC_URL": c.Auth.PublicURL, "VOX_APP_AUTH_CALLBACK_URL": c.Auth.AppCallbackURL, "GOOGLE_CLIENT_SECRET": c.Auth.GoogleClientSecret, "GOOGLE_REDIRECT_URL": c.Auth.GoogleRedirectURL, "VOX_AUTH_JWT_SECRET": c.Auth.JWTSecret, "VOX_AUTH_COOKIE_HASH_KEY": c.Auth.CookieHashKey, "VOX_AUTH_COOKIE_BLOCK_KEY": c.Auth.CookieBlockKey}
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
		return errors.New("VOX_PUBLIC_URL is invalid")
	}
	redirect, err := url.Parse(c.Auth.GoogleRedirectURL)
	if err != nil || redirect.String() != c.Auth.PublicURL+"/v1/auth/google/callback" {
		return errors.New("GOOGLE_REDIRECT_URL must equal VOX_PUBLIC_URL plus /v1/auth/google/callback")
	}
	if !validAppCallback(c.Auth.AppCallbackURL, c.Env) {
		return errors.New("VOX_APP_AUTH_CALLBACK_URL must be vox://auth/complete (or the fixed loopback callback in development)")
	}
	if c.Env != "development" && (public.Scheme != "https" || redirect.Scheme != "https") {
		return errors.New("production auth URLs must use HTTPS")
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
	productionCallback := app.Scheme == "vox" && app.Host == "auth" && app.Path == "/complete" && app.RawQuery == "" && app.Fragment == ""
	developmentCallback := environment == "development" && app.String() == "http://127.0.0.1:47821/auth/complete"
	return productionCallback || developmentCallback
}
