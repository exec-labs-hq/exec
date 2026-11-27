package main

import (
	"bytes"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/metrics"
)

func TestServeMetricsSetsReadAndIdleTimeouts(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	registry := metrics.New(logger)
	server := serveMetrics("127.0.0.1:0", registry, logger)
	if server == nil {
		t.Fatal("expected metrics server to bind")
	}
	defer shutdownMetrics(server, time.Second, logger)
	if server.ReadTimeout != 5*time.Second || server.IdleTimeout != 60*time.Second {
		t.Fatalf("ReadTimeout = %v, IdleTimeout = %v, want 5s and 60s", server.ReadTimeout, server.IdleTimeout)
	}
}

func TestShutdownMetricsLogsTimeoutError(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(started)
		<-release
		w.WriteHeader(http.StatusOK)
	})}
	go func() { _ = server.Serve(listener) }()
	defer close(release)

	go func() {
		resp, reqErr := http.Get("http://" + listener.Addr().String() + "/")
		if reqErr == nil {
			_ = resp.Body.Close()
		}
	}()
	<-started

	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	shutdownMetrics(server, time.Millisecond, logger)
	if !strings.Contains(logs.String(), "metrics shutdown failed") {
		t.Fatalf("expected shutdown failure log, got %q", logs.String())
	}
}
