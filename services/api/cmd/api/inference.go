package main

import (
	"log/slog"
	"net/http"

	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/providers/openrouter"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/usage"
)

// newInference wires the provider-neutral gateway. Each configured provider is
// registered here explicitly; adding one is a new adapter plus a few lines.
func newInference(cfg config.Gateway, shared *http.Transport, repo *usage.Repository, logger *slog.Logger, recorder *metrics.Registry) (*inference.Gateway, error) {
	// Models can take far longer than the shared pool's 10s response-header
	// limit to send a first byte, so inference gets its own pool. Deadlines
	// come from each request's context instead.
	modelTransport := shared.Clone()
	modelTransport.ResponseHeaderTimeout = 0
	modelHTTP := &http.Client{Transport: modelTransport}

	var providers []inference.Provider
	if cfg.OpenRouter.APIKey != "" {
		client, err := openrouter.New(openrouter.Config{
			APIKey: cfg.OpenRouter.APIKey, BaseURL: cfg.OpenRouter.BaseURL,
			AppURL: cfg.OpenRouter.AppURL, AppTitle: cfg.OpenRouter.AppTitle, HTTPClient: modelHTTP,
		})
		if err != nil {
			return nil, err
		}
		providers = append(providers, client.Provider())
	}
	registry, err := inference.NewRegistry(providers...)
	if err != nil {
		return nil, err
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry,
		Policy: inference.Policy{
			DefaultProvider: cfg.DefaultProvider, Aliases: cfg.Aliases, Allowed: cfg.AllowedModels,
			MaxOutputTokens: cfg.MaxOutputTokens,
		},
		Limits: inference.Limits{
			MaxConcurrent: cfg.MaxConcurrentPerUser, MaxPerMinute: cfg.MaxRequestsPerMinute,
			DailyBudgetUSD: cfg.DailyBudgetUSD,
		},
		// Readers always wire the blob store so rollbacks and rolling deploys replay manifests;
		// writers turn on only when EXEC_MEDIA_BLOB_STORE=1.
		Ledger: repo, Idempotency: repo, MediaBlobs: repo, ReadOnlyMediaBlobs: !cfg.MediaBlobStore,
		Logger: logger, Metrics: recorder,
	})
	if err != nil {
		return nil, err
	}
	return gateway, nil
}
