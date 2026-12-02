package main

import (
	"log/slog"
	"net/http"
	"os"

	"github.com/exec/api/internal/appactivity"
	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/db"
	apihttp "github.com/exec/api/internal/http"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/orchestration"
	"github.com/exec/api/internal/ossruntime"
	"github.com/exec/api/internal/osstoken"
	"github.com/exec/api/internal/runners"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/users"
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

func mustWireOSSDependencies(
	cfg *config.Config,
	dbHandles *db.Handles,
	transport *http.Transport,
	registry *metrics.Registry,
	logger *slog.Logger,
	httpDeps *apihttp.Dependencies,
) *ossruntime.Runtime {
	ossTokens := mustPrepareOSS(cfg, logger)
	var userMirror authmw.ClerkUserMirror
	if dbHandles.Pool != nil {
		userMirror = users.NewRepository(dbHandles.Pool)
	}
	usageRepo := usage.NewRepository(dbHandles.Pool)
	runnerService := runners.NewService(runners.NewRepository(dbHandles.Pool), logger)
	ossRuntime, err := ossruntime.New(ossruntime.Config{
		Inference: cfg.Inference, Transport: transport, Usage: usageRepo,
		Logger: logger, Metrics: registry, DrainGrace: inferenceDrainGrace, Tokens: ossTokens,
	})
	if err != nil {
		logger.Error("oss runtime configuration failed", "error", err)
		os.Exit(1)
	}
	httpDeps.Authenticate = authmw.RequireOSSUser(userMirror, ossTokens)
	httpDeps.AuthenticateInference = runners.AuthenticateInferenceOrClerk(httpDeps.Authenticate, runnerService)
	httpDeps.MetricsIngest = &handlers.MetricsIngest{Metrics: registry, Activity: appactivity.NewRepository(dbHandles.Pool)}
	httpDeps.Usage = &handlers.Usage{Repository: usageRepo}
	httpDeps.Orchestration = &handlers.Orchestration{Service: orchestration.NewService(orchestration.NewRepository(dbHandles.Pool))}
	httpDeps.Runners = runners.NewHandler(runnerService, registry)
	httpDeps.Inference, httpDeps.Media = ossRuntime.Inference(), ossRuntime.Media()
	httpDeps.VoiceLive, httpDeps.Dictation, httpDeps.VoicePreview = ossRuntime.VoiceLive(), ossRuntime.Dictation(), ossRuntime.VoicePreview()
	httpDeps.OSSProviders = ossRuntime.Providers()
	return ossRuntime
}
