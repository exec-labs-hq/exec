package openrouter

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/OpenRouterTeam/go-sdk/retry"
	"github.com/exec/api/internal/inference"
)

const upstreamSecret = "upstream-secret-detail"

var (
	noRetry   = &retry.Config{Strategy: "none"}
	fastRetry = &retry.Config{Strategy: "backoff", Backoff: &retry.BackoffStrategy{
		InitialInterval: 1, MaxInterval: 2, Exponent: 1.1, MaxElapsedTime: 50}}
)

func testClient(t *testing.T, server *httptest.Server, policy *retry.Config) *Client {
	t.Helper()
	client, err := New(Config{APIKey: "sk-or-test", BaseURL: server.URL, HTTPClient: server.Client(),
		AppURL: "https://exec.test", AppTitle: "Exec Test", retry: policy})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func testDecision() inference.DecisionRequest {
	return inference.DecisionRequest{Model: "typesafe/jev-1.13", State: inference.Text("s"),
		Questions: map[string]inference.Question{"a": {Type: inference.QuestionNoul, Instructions: inference.Text("?")}}}
}

// TestEveryUpstreamStatusIsClassified proves each status OpenRouter documents,
// plus unknown ones, becomes the right Kind without leaking provider text.
func TestEveryUpstreamStatusIsClassified(t *testing.T) {
	cases := map[int]inference.Kind{
		400: inference.KindInvalidRequest, 401: inference.KindProviderCredentials, 402: inference.KindOutOfCredits,
		403: inference.KindForbidden, 404: inference.KindModelUnavailable, 408: inference.KindTimeout,
		409: inference.KindUpstreamRejected, 410: inference.KindUpstreamRejected, 413: inference.KindTooLarge,
		418: inference.KindUpstreamRejected, 422: inference.KindInvalidRequest, 429: inference.KindRateLimited,
		500: inference.KindUpstreamFailure, 502: inference.KindUpstreamFailure, 503: inference.KindUpstreamBusy,
		504: inference.KindTimeout, 524: inference.KindTimeout, 529: inference.KindUpstreamBusy,
		599: inference.KindUpstreamFailure,
	}
	for status, kind := range cases {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Retry-After", "7")
				w.WriteHeader(status)
				fmt.Fprintf(w, `{"error":{"code":%d,"message":%q}}`, status, upstreamSecret)
			}))
			defer server.Close()
			_, err := testClient(t, server, noRetry).Decide(context.Background(), testDecision())
			typed := inference.AsError(err)
			if typed.Kind != kind || typed.Status != status || typed.Provider != Name {
				t.Fatalf("got kind=%s status=%d provider=%q, want %s/%d", typed.Kind, typed.Status, typed.Provider, kind, status)
			}
			if strings.Contains(typed.Error(), upstreamSecret) || typed.Err != nil {
				t.Fatalf("provider text reachable through the error: %q cause=%v", typed.Error(), typed.Err)
			}
			if typed.RetryAfter != 7*time.Second {
				t.Fatalf("RetryAfter = %v, want 7s", typed.RetryAfter)
			}
		})
	}
}

// A paid call is never resent: if the first attempt ran, a resend is a second
// charge behind one ledger row. Only the idempotent catalog read retries 5xx.
func TestOnlyIdempotentReadsRetry(t *testing.T) {
	calls := func(status int, call func(*Client) error) int32 {
		var count atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			count.Add(1)
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(status)
			fmt.Fprintf(w, `{"error":{"code":%d,"message":"x"}}`, status)
		}))
		defer server.Close()
		if err := call(testClient(t, server, fastRetry)); err == nil {
			t.Fatalf("%d: expected an error", status)
		}
		return count.Load()
	}
	decide := func(c *Client) error { _, err := c.Decide(context.Background(), testDecision()); return err }
	chat := func(c *Client) error { _, err := c.Chat(context.Background(), chatHello); return err }
	stream := func(c *Client) error { _, err := c.ChatStream(context.Background(), chatHello); return err }
	models := func(c *Client) error { _, err := c.fetchModels(context.Background()); return err }
	for _, status := range []int{500, 502, 429, 400} {
		for name, call := range map[string]func(*Client) error{"decide": decide, "chat": chat, "stream": stream} {
			if n := calls(status, call); n != 1 {
				t.Errorf("%s %d: sent %d times, want exactly once", name, status, n)
			}
		}
	}
	if n := calls(500, models); n < 2 {
		t.Errorf("catalog 500: sent %d times, want a bounded retry", n)
	}
	if n := calls(429, models); n != 1 {
		t.Errorf("catalog 429: sent %d times, want no retry", n)
	}
}

func TestLocalFailuresAreClassified(t *testing.T) {
	release := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
		case <-release:
		}
	}))
	defer slow.Close()
	defer close(release) // runs first: never let Close wait on a parked handler
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := testClient(t, slow, noRetry).Decide(ctx, testDecision()); inference.AsError(err).Kind != inference.KindTimeout {
		t.Errorf("deadline -> %v", err)
	}
	canceled, stop := context.WithCancel(context.Background())
	stop()
	if _, err := testClient(t, slow, noRetry).Decide(canceled, testDecision()); inference.AsError(err).Kind != inference.KindCanceled {
		t.Errorf("canceled -> %v", err)
	}

	garbage := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"answers": [`))
	}))
	defer garbage.Close()
	if _, err := testClient(t, garbage, noRetry).Decide(context.Background(), testDecision()); inference.AsError(err).Retryable() == false {
		t.Errorf("truncated body -> %v, want a retryable kind", err)
	}

	wrongType := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(`<html>maintenance</html>`))
	}))
	defer wrongType.Close()
	if _, err := testClient(t, wrongType, noRetry).Decide(context.Background(), testDecision()); inference.AsError(err).Kind != inference.KindBadResponse {
		t.Errorf("unexpected content type -> %v", err)
	}

	closed := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	client := testClient(t, closed, noRetry)
	closed.Close()
	if _, err := client.Decide(context.Background(), testDecision()); inference.AsError(err).Kind != inference.KindNetwork {
		t.Errorf("connection refused -> %v", err)
	}
}

func TestParseRetryAfter(t *testing.T) {
	now := time.Date(2026, 9, 29, 12, 0, 0, 0, time.UTC)
	cases := map[string]time.Duration{
		"":                              0,
		"12":                            12 * time.Second,
		"-3":                            0,
		"soon":                          0,
		"99999999999999":                maxRetryAfter,
		"Tue, 29 Sep 2026 12:00:30 GMT": 30 * time.Second,
		"Tue, 29 Sep 2026 11:00:00 GMT": 0,
	}
	for value, want := range cases {
		header := http.Header{}
		header.Set("Retry-After", value)
		if got := parseRetryAfter(header, now); got != want {
			t.Errorf("Retry-After %q = %v, want %v", value, got, want)
		}
	}
	header := http.Header{}
	header.Set("Retry-After-Ms", "1500")
	header.Set("Retry-After", "60")
	if got := parseRetryAfter(header, now); got != 1500*time.Millisecond {
		t.Errorf("retry-after-ms must win, got %v", got)
	}
}
