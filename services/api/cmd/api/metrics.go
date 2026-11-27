package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/exec/api/internal/metrics"
)

// serveMetrics exposes /metrics for Prometheus on an internal address, apart
// from the public listener so the endpoint can never be reached through the
// public router. A bind failure is logged and the API carries on: losing
// scrapes is better than losing the product.
func serveMetrics(addr string, registry *metrics.Registry, logger *slog.Logger) *http.Server {
	if addr == "" {
		return nil
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		logger.Error("metrics listener failed to bind", "addr", addr, "error", err)
		return nil
	}
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", registry.Handler())
	server := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       5 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		if err := server.Serve(listener); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("metrics server failed", "error", err)
		}
	}()
	logger.Info("metrics listening", "addr", listener.Addr().String())
	return server
}

func shutdownMetrics(server *http.Server, timeout time.Duration, logger *slog.Logger) {
	if server == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if err := server.Shutdown(ctx); err != nil && logger != nil {
		logger.Warn("metrics shutdown failed", "error", err)
	}
}
