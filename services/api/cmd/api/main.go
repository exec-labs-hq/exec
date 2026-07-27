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

	"github.com/exec/api/internal/auth"
	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/db"
	apihttp "github.com/exec/api/internal/http"
	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/inference"
	inferrec "github.com/exec/api/internal/inference/recorder"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/users"
)

const shutdownTimeout = 10 * time.Second

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	cfg := config.Load()
	if err := cfg.Validate(); err != nil {
		logger.Error("invalid configuration", "error", err)
		os.Exit(1)
	}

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
	bifrost, err := inference.NewClient(cfg.Inference.BifrostBaseURL, &http.Client{Transport: transport})
	if err != nil {
		logger.Error("Bifrost client initialization failed", "error", err)
		os.Exit(1)
	}
	pricing, err := inference.LoadPricingCatalog(cfg.Inference.PricingFile)
	if err != nil {
		logger.Error("direct pricing initialization failed", "error", err)
		os.Exit(1)
	}

	var httpDeps apihttp.Dependencies
	var usageRecorder *inferrec.Recorder
	if cfg.AuthConfigured() {
		oidcCtx, cancelOIDC := context.WithTimeout(ctx, 10*time.Second)
		google, err := auth.NewGoogleClient(oidcCtx, cfg.Auth.GoogleClientID, cfg.Auth.GoogleClientSecret, cfg.Auth.GoogleRedirectURL)
		cancelOIDC()
		if err != nil {
			logger.Error("google oidc initialization failed", "error", err)
			os.Exit(1)
		}
		authRepo := auth.NewRepository(dbHandles.Pool)
		userRepo := users.NewRepository(dbHandles.Pool)
		login := auth.NewLoginService(authRepo, userRepo, google)
		cookies := auth.NewFlowCookies(cfg.Auth.CookieHashKey, cfg.Auth.CookieBlockKey, cfg.Env != "development")
		tokens := auth.NewAccessTokens(cfg.Auth.JWTSecret, cfg.Auth.AccessTTL)
		sessions := auth.NewSessionService(authRepo, userRepo, tokens, cfg.Auth.RefreshTTL, cfg.Auth.AbsoluteTTL)
		httpDeps.Auth = &handlers.Auth{Login: login, Cookies: cookies, AppCallback: cfg.Auth.AppCallbackURL}
		httpDeps.Sessions = &handlers.Sessions{Service: sessions}
		httpDeps.Me = &handlers.Me{Users: userRepo}
		httpDeps.Tokens = tokens
		usageRecorder = inferrec.New(dbHandles.Pool, bifrost, logger, 1024, 2)
		httpDeps.Completions = &handlers.Completions{Client: bifrost, Recorder: usageRecorder}
		httpDeps.STT = &handlers.STT{
			Bifrost:  bifrost,
			Deepgram: inference.NewDeepgram(inference.DeepgramConfig{APIKey: cfg.Inference.DeepgramAPIKey, Model: cfg.Inference.DeepgramModel, Language: cfg.Inference.DeepgramLanguage, EndpointingMS: cfg.Inference.DeepgramEndpointingMS, MIPOptOut: cfg.Inference.DeepgramMIPOptOut}),
			Recorder: usageRecorder, Pricing: pricing, DefaultModel: cfg.Inference.DeepgramModel,
		}
		httpDeps.TTS = &handlers.TTS{
			Bifrost:  bifrost,
			Cartesia: inference.NewCartesia(inference.CartesiaConfig{APIKey: cfg.Inference.CartesiaAPIKey, Model: cfg.Inference.CartesiaModelID, Voice: cfg.Inference.CartesiaVoiceID, Version: cfg.Inference.CartesiaAPIVersion, HTTP: &http.Client{Transport: transport}}),
			Recorder: usageRecorder, Pricing: pricing, DefaultCartesiaModel: cfg.Inference.CartesiaModelID,
		}
		httpDeps.Usage = &handlers.Usage{Repository: usage.NewRepository(dbHandles.Pool)}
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
	if usageRecorder != nil {
		if err := usageRecorder.Close(shutdownCtx); err != nil {
			logger.Error("usage recorder shutdown failed", "error", err)
			os.Exit(1)
		}
	}
	logger.Info("exec api stopped")
}
