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

	"github.com/vox/api/internal/auth"
	"github.com/vox/api/internal/config"
	"github.com/vox/api/internal/db"
	apihttp "github.com/vox/api/internal/http"
	"github.com/vox/api/internal/http/handlers"
	"github.com/vox/api/internal/users"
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

	dbHandles, err := db.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		logger.Error("database initialization failed", "error", err)
		os.Exit(1)
	}
	defer dbHandles.Close()

	var httpDeps apihttp.Dependencies
	if cfg.AuthConfigured() {
		google, err := auth.NewGoogleClient(ctx, cfg.Auth.GoogleClientID, cfg.Auth.GoogleClientSecret, cfg.Auth.GoogleRedirectURL)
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
	}

	server := &http.Server{
		Addr:              cfg.Addr,
		Handler:           apihttp.NewRouter(httpDeps),
		ReadHeaderTimeout: 5 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("starting vox api", "addr", cfg.Addr, "env", cfg.Env, "db_configured", cfg.DatabaseURL != "")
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
	logger.Info("vox api stopped")
}
