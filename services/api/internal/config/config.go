// Package config reads runtime settings for the Vox API service.
package config

import "os"

type Config struct {
	Addr string
	DatabaseURL string
	Env string
}

// Load returns config from environment variables with local-development
// defaults. PORT is accepted so container platforms can set only a port number;
// ADDR wins when both are set because it is more explicit.
func Load() Config {
	addr := os.Getenv("ADDR")
	if addr == "" {
		if port := os.Getenv("PORT"); port != "" {
			addr = ":" + port
		} else {
			addr = ":8080"
		}
	}

	env := os.Getenv("APP_ENV")
	if env == "" {
		env = "local"
	}

	return Config{
		Addr:        addr,
		DatabaseURL: os.Getenv("DATABASE_URL"),
		Env:         env,
	}
}
