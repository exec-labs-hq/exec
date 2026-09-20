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
	"github.com/exec/api/internal/clerkorg"
	"github.com/exec/api/internal/clerkwebhooks"
	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/db"
	"github.com/exec/api/internal/goals"
	apihttp "github.com/exec/api/internal/http"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/loops"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/orchestration"
	"github.com/exec/api/internal/organizations"
	"github.com/exec/api/internal/plans"
	"github.com/exec/api/internal/realtime"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/users"
)

const shutdownTimeout = 10 * time.Second

var (
	buildVersion = "0.0.1"
	buildCommit  = "unknown"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := config.Load()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: logLevel(cfg.LogLevel)}))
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

	dbCtx, cancelDB := context.WithTimeout(ctx, 10*time.Second)
	dbHandles, err := db.Open(dbCtx, cfg.DatabaseURL)
	cancelDB()
	if err != nil {
		logger.Error("database initialization failed", "error", err)
		os.Exit(1)
	}
	defer dbHandles.Close()

	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment, MaxIdleConns: 256, MaxIdleConnsPerHost: 64,
		IdleConnTimeout: 90 * time.Second, TLSHandshakeTimeout: 5 * time.Second,
		ResponseHeaderTimeout: 10 * time.Second, ExpectContinueTimeout: time.Second,
		ForceAttemptHTTP2: true,
	}
	httpDeps := apihttp.Dependencies{Diagnostics: diagnostics}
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
		usageRepo := usage.NewRepository(dbHandles.Pool)
		httpDeps.Usage = &handlers.Usage{Repository: usageRepo}
		httpDeps.OrganizationUsage = &handlers.OrganizationUsage{
			Repository: usageRepo, Organizations: organizationService,
		}
		// Cadence plans reuse the organization service as the membership source of
		// truth for reviewer validation.
		planRepo := plans.NewRepository(dbHandles.Pool)
		httpDeps.Plans = &handlers.Plans{Service: plans.NewService(planRepo, organizationService)}
		// Loops need no membership gateway: reads are gated by the organization
		// capability plus Project visibility, and writes by Loop ownership.
		httpDeps.Loops = &handlers.Loops{Service: loops.NewService(loops.NewRepository(dbHandles.Pool))}
		// Goals are the shared, lagging projection of local execution. Their
		// service accepts only owner-authenticated, monotonic summaries.
		httpDeps.Goals = &handlers.Goals{Service: goals.NewService(goals.NewRepository(dbHandles.Pool))}
		// Orchestration configuration is authoritative organization state, read and
		// written directly, with member-level capabilities and no per-item owner.
		httpDeps.Orchestration = &handlers.Orchestration{
			Service: orchestration.NewService(orchestration.NewRepository(dbHandles.Pool)),
		}
		if cfg.Inference.OpenAIAPIKey != "" {
			httpDeps.Realtime = &handlers.Realtime{Minter: &realtime.Minter{
				APIKey: cfg.Inference.OpenAIAPIKey, Model: cfg.Inference.RealtimeModel,
				Voice:         cfg.Inference.RealtimeVoice,
				AllowedModels: cfg.Inference.RealtimeAllowedModels,
				AllowedVoices: cfg.Inference.RealtimeAllowedVoices,
				HTTP:          &http.Client{Transport: transport},
			}}
		}
	}

	server := &http.Server{
		Addr:              cfg.Addr,
		Handler:           apihttp.NewRouter(httpDeps),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
		// Streaming routes own phase and idle deadlines; a global WriteTimeout
		// would terminate healthy SSE/audio/WebSocket responses mid-stream.
		WriteTimeout: 0,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("starting exec api", "addr", cfg.Addr, "env", cfg.Env, "db_configured", cfg.DatabaseURL != "")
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
	logger.Info("exec api stopped")
}

func logLevel(value string) slog.Level {
	var level slog.Level
	if err := level.UnmarshalText([]byte(value)); err != nil {
		return slog.LevelInfo
	}
	return level
}
