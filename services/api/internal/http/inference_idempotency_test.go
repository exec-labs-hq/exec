package http

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

const idempotencyKey = "exec-decide-v1-0123456789abcdef0123456789abcdef"

// doKeyed sends one decision request carrying an idempotency key.
func (f inferenceFixture) doKeyed(key, body string) (int, string) {
	f.t.Helper()
	return f.doWithHeaders(body, map[string]string{"Idempotency-Key": key})
}

// A lost response must not cost a second purchase: the retry carries the same
// key, so the gateway replays the recorded decision instead of calling the
// provider again.
func TestDecisionRetryAfterLostResponseBuysOnce(t *testing.T) {
	fixture := newInferenceFixture(t, testAuthentication)
	var purchases atomic.Int32
	fixture.provider.DecideFunc = func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		purchases.Add(1)
		noul := 0.9
		return inference.DecisionResponse{ID: "gen-1", Model: "typesafe/jev-1.13",
			Answers: map[string]inference.Answer{"safe": {Type: inference.QuestionNoul, Noul: &noul}}}, nil
	}
	first, firstBody := fixture.doKeyed(idempotencyKey, decisionBody)
	second, secondBody := fixture.doKeyed(idempotencyKey, decisionBody)
	if first != http.StatusOK || second != http.StatusOK {
		t.Fatalf("statuses = %d, %d", first, second)
	}
	if got := purchases.Load(); got != 1 {
		t.Fatalf("provider purchases = %d, want 1", got)
	}
	if !strings.Contains(secondBody, `"gen-1"`) || firstBody != secondBody {
		t.Fatalf("replay body = %s, want %s", secondBody, firstBody)
	}
}

func countingProvider(purchases *atomic.Int32, gate <-chan struct{}) *inferencetest.Provider {
	return &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		n := purchases.Add(1)
		if gate != nil {
			<-gate
		}
		noul := 0.9
		return inference.DecisionResponse{ID: fmt.Sprintf("gen-%d", n), Model: "typesafe/jev-1.13",
			Answers: map[string]inference.Answer{"safe": {Type: inference.QuestionNoul, Noul: &noul}}}, nil
	}}
}

// The real failure: the client's own timeout fires while the gateway is still
// working, and the gateway finishes and is charged. The retry must find it.
func TestDecisionRetryAfterClientTimeoutBuysOnce(t *testing.T) {
	var purchases atomic.Int32
	gate := make(chan struct{})
	fixture := newInferenceFixtureOn(t, testAuthentication, countingProvider(&purchases, gate),
		&inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
	server := httptest.NewServer(fixture.router)
	defer server.Close()
	post := func(timeout time.Duration) (*http.Response, error) {
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		request, _ := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/v1/inference/decisions", strings.NewReader(decisionBody))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("Idempotency-Key", idempotencyKey)
		authorizeTestRequest(request)
		return server.Client().Do(request)
	}
	if response, err := post(150 * time.Millisecond); err == nil {
		response.Body.Close()
		t.Fatal("the first request should time out on the client")
	}
	close(gate)
	var replay *http.Response
	deadline := time.Now().Add(5 * time.Second)
	for {
		response, err := post(2 * time.Second)
		if err != nil {
			t.Fatal(err)
		}
		if response.StatusCode == http.StatusOK {
			replay = response
			break
		}
		response.Body.Close()
		if response.StatusCode != http.StatusConflict || time.Now().After(deadline) {
			t.Fatalf("retry status = %d", response.StatusCode)
		}
		time.Sleep(10 * time.Millisecond) // the abandoned call is still settling
	}
	defer replay.Body.Close()
	if replay.Header.Get("Idempotent-Replayed") != "true" {
		t.Fatal("the retry was not marked as a replay")
	}
	if got := purchases.Load(); got != 1 {
		t.Fatalf("provider purchases = %d, want 1", got)
	}
}

func TestDecisionRetryAfterRestartBuysOnce(t *testing.T) {
	var purchases atomic.Int32
	ledger, store := &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{}
	first := newInferenceFixtureOn(t, testAuthentication, countingProvider(&purchases, nil), ledger, store)
	restarted := newInferenceFixtureOn(t, testAuthentication, countingProvider(&purchases, nil), ledger, store)
	if code, body := first.doKeyed(idempotencyKey, decisionBody); code != http.StatusOK {
		t.Fatalf("first = %d %s", code, body)
	}
	code, body := restarted.doKeyed(idempotencyKey, decisionBody)
	if code != http.StatusOK || !strings.Contains(body, `"gen-1"`) {
		t.Fatalf("after restart = %d %s", code, body)
	}
	if got := purchases.Load(); got != 1 {
		t.Fatalf("provider purchases = %d, want 1", got)
	}
}

// The provider times out after accepting the call. The client retries with the
// same key. The gateway must not send a second paid request.
func TestDecisionRetryAfterProviderTimeoutDoesNotBuyAgain(t *testing.T) {
	var purchases atomic.Int32
	provider := &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		purchases.Add(1)
		return inference.DecisionResponse{}, &inference.Error{Kind: inference.KindTimeout, Status: 504}
	}}
	fixture := newInferenceFixtureOn(t, testAuthentication, provider, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})

	if code, body := fixture.doKeyed(idempotencyKey, decisionBody); code != http.StatusGatewayTimeout {
		t.Fatalf("first attempt = %d %s", code, body)
	}
	code, body := fixture.doKeyed(idempotencyKey, decisionBody)
	if code != http.StatusConflict || !strings.Contains(body, `"idempotency_outcome_unknown"`) || !strings.Contains(body, `"retryable":false`) {
		t.Fatalf("retry = %d %s", code, body)
	}
	if got := purchases.Load(); got != 1 {
		t.Fatalf("provider purchases = %d, want 1", got)
	}
}

func TestDecisionIdempotencyErrorContract(t *testing.T) {
	var purchases atomic.Int32
	fixture := newInferenceFixtureOn(t, testAuthentication, countingProvider(&purchases, nil),
		&inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
	if code, _ := fixture.doKeyed(idempotencyKey, decisionBody); code != http.StatusOK {
		t.Fatalf("setup = %d", code)
	}
	code, body := fixture.doKeyed(idempotencyKey, strings.Replace(decisionBody, "rm -rf dist", "ls", 1))
	if code != http.StatusUnprocessableEntity || !strings.Contains(body, `"idempotency_key_reuse"`) || !strings.Contains(body, `"retryable":false`) {
		t.Fatalf("reused key = %d %s", code, body)
	}
	if code, body := fixture.doKeyed("too-short", decisionBody); code != http.StatusBadRequest || !strings.Contains(body, "invalid_request") {
		t.Fatalf("short key = %d %s", code, body)
	}
	if got := purchases.Load(); got != 1 {
		t.Fatalf("provider purchases = %d, want 1", got)
	}
}

// Without a key the route behaves as before: every request is its own paid call.
func TestDecisionWithoutKeyStillBuysEachTime(t *testing.T) {
	var purchases atomic.Int32
	fixture := newInferenceFixtureOn(t, testAuthentication, countingProvider(&purchases, nil),
		&inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
	fixture.do(http.MethodPost, "/v1/inference/decisions", decisionBody)
	fixture.do(http.MethodPost, "/v1/inference/decisions", decisionBody)
	if got := purchases.Load(); got != 2 {
		t.Fatalf("provider purchases = %d, want 2", got)
	}
}
