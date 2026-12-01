package main

import (
	"log/slog"
	"os"

	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/ossruntime"
	"github.com/exec/api/internal/osstoken"
)

// prepareOSS readies Open-Source Mode before the runtime is built. It opens (or mints) the per-user
// local credential and applies the desktop host's saved provider record on top of the environment,
// so a saved key wins and a removed key stays removed across API restarts without any host push.
func prepareOSS(cfg *config.Config, logger *slog.Logger) (*osstoken.Verifier, error) {
	tokenPath, err := osstoken.Path()
	if err != nil {
		return nil, err
	}
	verifier, err := osstoken.Open(tokenPath)
	if err != nil {
		return nil, err
	}
	if providersPath, err := ossruntime.ProvidersFilePath(); err == nil {
		cfg.Inference.GeminiAPIKey, cfg.Inference.Gateway.OpenRouter.APIKey = ossruntime.ApplyProvidersFile(
			providersPath, cfg.Inference.GeminiAPIKey, cfg.Inference.Gateway.OpenRouter.APIKey, logger)
	} else {
		logger.Warn("oss providers path unavailable; using environment keys only")
	}
	return verifier, nil
}

// mustPrepareOSS stops startup when the local credential cannot be established, because serving the
// API without it would leave every route unauthenticated.
func mustPrepareOSS(cfg *config.Config, logger *slog.Logger) *osstoken.Verifier {
	verifier, err := prepareOSS(cfg, logger)
	if err != nil {
		logger.Error("oss local credential unavailable", "error_kind", "token_file")
		os.Exit(1)
	}
	return verifier
}
