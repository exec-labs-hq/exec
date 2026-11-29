package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/clerk/clerk-sdk-go/v2"
	"github.com/exec/api/internal/appactivity"
	"github.com/exec/api/internal/clerkorg"
	"github.com/exec/api/internal/clerkwebhooks"
	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/db"
	apihttp "github.com/exec/api/internal/http"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/providers/openrouter"
	"github.com/exec/api/internal/logging"
	"github.com/exec/api/internal/media"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/orchestration"
	"github.com/exec/api/internal/organizations"
	"github.com/exec/api/internal/runners"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/users"
	"github.com/exec/api/internal/voicelive"
	"github.com/exec/api/internal/voicepreview"
)

const shutdownTimeout = 10 * time.Second

// inferenceDrainGrace is how long in-flight inference may keep running after
// shutdown starts. Then it is stopped, so each call settles its usage (within
// its 5s ledger bound) before shutdownTimeout ends the process.
const inferenceDrainGrace = 3 * time.Second

var (
	buildVersion = "0.0.1"
	buildCommit  = "unknown"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()
	logger := logging.New(logging.Config{
		Service: "exec-api", Env: cfg.Env, Version: buildVersion, Commit: buildCommit, Level: cfg.LogLevel,
	})
	slog.SetDefault(logger)
	if err := cfg.Validate(); err != nil {
		logger.Error("invalid configuration", "error", err)
		os.Exit(1)
	}
	diagnostics := observability.New(observability.Config{
		Directory: cfg.DiagnosticsDirectory,
		Level:     cfg.DiagnosticsLevel,
		Logger:    logger,
		Build: observability.Build{
			AppVersion: buildVersion, CommitSHA: buildCommit, Channel: "service",
		},
	})
	defer diagnostics.Close()
	registry := metrics.New(logger)
	metricsServer := serveMetrics(cfg.MetricsAddr, registry, logger)

	dbCtx, cancelDB := context.WithTimeout(ctx, 10*time.Second)
	dbHandles, err := db.Open(dbCtx, cfg.DatabaseURL)
	cancelDB()
	if err != nil {
		logger.Error("database initialization failed", "error", err)
		os.Exit(1)
	}
	defer dbHandles.Close()
	if dbHandles.Pool == nil {
		logger.Warn("database is not configured; persistence is disabled")
	} else {
		logger.Info("database ready")
		registry.WatchPool(func() metrics.PoolStats {
			stat := dbHandles.Pool.Stat()
			return metrics.PoolStats{Idle: stat.IdleConns(), InUse: stat.AcquiredConns(), Max: stat.MaxConns()}
		})
	}

	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment, MaxIdleConns: 256, MaxIdleConnsPerHost: 64,
		IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 5 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second, ExpectContinueTimeout: time.Second,
		ForceAttemptHTTP2: true,
	}
	if !cfg.AuthConfigured() {
		logger.Warn("auth is not configured; only unauthenticated routes are served", "env", cfg.Env)
	}
	httpDeps := apihttp.Dependencies{Diagnostics: diagnostics, Metrics: registry}
	var inferenceGateway *inference.Gateway
	if cfg.AuthConfigured() {
		clerk.SetKey(cfg.Auth.ClerkSecretKey)
		userRepo := users.NewRepository(dbHandles.Pool)
		httpDeps.Authenticate = authmw.RequireClerkFor(cfg.Auth.ClerkAuthorizedParties, userRepo)
		organizationRepo := organizations.NewRepository(dbHandles.Pool)
		if cfg.Auth.ClerkWebhookSigningSecret != "" {
			httpDeps.Webhook = &handlers.ClerkWebhook{
				Events:        clerkwebhooks.NewProcessor(organizationRepo),
				SigningSecret: cfg.Auth.ClerkWebhookSigningSecret,
			}
		}
		// The gateway reuses the shared pooled transport so provider calls do not
		// create their own connection pool.
		gateway := clerkorg.NewSDKGateway(cfg.Auth.ClerkSecretKey, &http.Client{Transport: transport})
		organizationService := organizations.NewService(organizationRepo, gateway, userRepo, logger)
		httpDeps.Organizations = &handlers.Organizations{Service: organizationService}
		httpDeps.OrganizationMemberships = organizationService
		httpDeps.MetricsIngest = &handlers.MetricsIngest{
			Metrics: registry, Activity: appactivity.NewRepository(dbHandles.Pool),
		}
		usageRepo := usage.NewRepository(dbHandles.Pool)
		httpDeps.Usage = &handlers.Usage{Repository: usageRepo}
		httpDeps.OrganizationUsage = &handlers.OrganizationUsage{
			Repository: usageRepo, Organizations: organizationService,
		}
		// Orchestration configuration is authoritative organization state, read and
		// written directly, with member-level capabilities and no per-item owner.
		httpDeps.Orchestration = &handlers.Orchestration{
			Service: orchestration.NewService(orchestration.NewRepository(dbHandles.Pool)),
		}
		runnerService := runners.NewService(runners.NewRepository(dbHandles.Pool), logger)
		httpDeps.Runners = runners.NewHandler(runnerService, registry)
		httpDeps.AuthenticateInference = runners.AuthenticateInferenceOrClerk(httpDeps.Authenticate, runnerService)
		if cfg.Inference.Gateway.Enabled() {
			var err error
			inferenceGateway, err = newInference(cfg.Inference.Gateway, transport, usageRepo, logger, registry)
			if err != nil {
				logger.Error("inference gateway configuration failed", "error", err)
				os.Exit(1)
			}
			httpDeps.Inference = &handlers.Inference{Gateway: inferenceGateway, Logger: logger}
			httpDeps.Media = &media.Handler{Service: &media.Service{Gateway: inferenceGateway}}
		}
		if cfg.Inference.GeminiAPIKey != "" {
			// One effective policy for samples and calls; an incompatible legacy setting stops the
			// API with an actionable message instead of silently breaking every voice session.
			liveModel, liveVoices, err := voicelive.GeminiConfig(cfg.Inference.LiveModel, cfg.Inference.LiveAllowedVoices)
			if err != nil {
				logger.Error("voice live configuration is invalid", "error", err)
				os.Exit(1)
			}
			httpDeps.VoicePreview = &voicepreview.Handler{
				Provider:      voicepreview.ProviderGemini,
				APIKey:        cfg.Inference.GeminiAPIKey,
				Model:         liveModel,
				AllowedVoices: liveVoices,
				HTTP:          &http.Client{Transport: transport},
			}
			relay, err := voicelive.New(voicelive.Config{
				Provider:      voicelive.ProviderGemini,
				APIKey:        cfg.Inference.GeminiAPIKey,
				Model:         liveModel,
				AllowedVoices: liveVoices,
				Logger:        logger,
				Metrics:       registry,
			})
			if err != nil {
				logger.Error("voicelive init failed", "error", err)
				os.Exit(1)
			}
			httpDeps.VoiceLive = &handlers.VoiceLive{Relay: relay}
		}
	}

	server := &http.Server{
		Addr:              cfg.Addr,
		Handler:           apihttp.NewRouter(httpDeps),
		ReadHeaderTimeout: 5 * time.Second,
		// Media upload routes extend per-request read deadlines via ResponseController.
		ReadTimeout:    15 * time.Second,
		IdleTimeout:    60 * time.Second,
		MaxHeaderBytes: 1 << 20,
		// Streaming routes own phase and idle deadlines; a global WriteTimeout
		// would terminate healthy SSE/audio/WebSocket responses mid-stream.
		WriteTimeout: 0,
	}

	if inferenceGateway != nil {
		// Streams run for minutes; without a drain they would outlive the
		// shutdown timeout and be killed with their usage still pending.
		server.RegisterOnShutdown(func() {
			time.Sleep(inferenceDrainGrace)
			inferenceGateway.Stop()
		})
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("starting exec api", "addr", cfg.Addr, "auth_configured", cfg.AuthConfigured(),
			"inference_enabled", cfg.Inference.Gateway.Enabled(), "diagnostics_dir_set", cfg.DiagnosticsDirectory != "")
		errCh <- server.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutdown signal received")
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("http server failed", "error", err)
			os.Exit(1)
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), shutdownTimeout)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("http shutdown failed", "error", err)
		os.Exit(1)
	}
	shutdownMetrics(metricsServer, time.Second, logger)
	logger.Info("exec api stopped")
}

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
