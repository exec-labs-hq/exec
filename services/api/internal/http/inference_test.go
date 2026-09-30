package http

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/observability"
)

const upstreamLeak = "upstream-provider-detail"

var quietLogger = slog.New(slog.NewTextHandler(io.Discard, nil))

type inferenceFixture struct {
	t        *testing.T
	router   http.Handler
	provider *inferencetest.Provider
	ledger   *inferencetest.Ledger
	store    *inferencetest.IdempotencyStore
}

func newInferenceFixture(t *testing.T, authenticate func(http.Handler) http.Handler) inferenceFixture {
	t.Helper()
	return newInferenceFixtureOn(t, authenticate, &inferencetest.Provider{}, &inferencetest.Ledger{}, &inferencetest.IdempotencyStore{})
}

// newInferenceFixtureOn builds a server over the given provider and durable
// state. Two fixtures sharing a ledger and store model an API restart.
func newInferenceFixtureOn(t *testing.T, authenticate func(http.Handler) http.Handler, provider *inferencetest.Provider,
	ledger *inferencetest.Ledger, store *inferencetest.IdempotencyStore) inferenceFixture {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Chat: provider, Decide: provider, Catalog: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: ledger, Idempotency: store, Logger: quietLogger,
		Policy: inference.Policy{DefaultProvider: "openrouter",
			Aliases: map[string]string{"decide": "openrouter:typesafe/jev-1.13", "fast": "openrouter:anthropic/haiku"},
			Allowed: []string{"openrouter:typesafe/*", "openrouter:anthropic/*"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	// The full production middleware chain, including diagnostics, so the
	// streaming handler's per-write deadlines are exercised through every
	// response-writer wrapper.
	diagnostics := observability.New(observability.Config{Directory: t.TempDir()})
	t.Cleanup(diagnostics.Close)
	router := NewRouter(Dependencies{Authenticate: authenticate,
		Diagnostics: diagnostics,
		Inference:   &handlers.Inference{Gateway: gateway, Logger: quietLogger}})
	return inferenceFixture{t: t, router: router, provider: provider, ledger: ledger, store: store}
}

// do sends one request over a real connection, which streaming needs: a
// response recorder cannot carry write deadlines.
func (f inferenceFixture) do(method, path, body string) *httptest.ResponseRecorder {
	f.t.Helper()
	return f.doWith(method, path, body, nil)
}

// doWithHeaders posts one decision request with extra headers.
func (f inferenceFixture) doWithHeaders(body string, headers map[string]string) (int, string) {
	f.t.Helper()
	recorder := f.doWith(http.MethodPost, "/v1/inference/decisions", body, headers)
	return recorder.Code, recorder.Body.String()
}

func (f inferenceFixture) doWith(method, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	f.t.Helper()
	server := httptest.NewServer(f.router)
	defer server.Close()
	request, err := http.NewRequest(method, server.URL+path, strings.NewReader(body))
	if err != nil {
		f.t.Fatal(err)
	}
	request.Header.Set("Content-Type", "application/json")
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	authorizeTestRequest(request)
	response, err := server.Client().Do(request)
	if err != nil {
		f.t.Fatal(err)
	}
	defer response.Body.Close()
	recorder := httptest.NewRecorder()
	recorder.Code = response.StatusCode
	for key, values := range response.Header {
		recorder.Header()[key] = values
	}
	if _, err := io.Copy(recorder.Body, response.Body); err != nil {
		f.t.Fatal(err)
	}
	return recorder
}

const decisionBody = `{"model":"decide","state":{"command":"rm -rf dist"},"questions":{"safe":{"type":"noul","instructions":"Reversible?"}}}`

func TestInferenceRoutesRequireAuthentication(t *testing.T) {
	fixture := newInferenceFixture(t, testAuthentication)
	for _, route := range [][2]string{{http.MethodPost, "/v1/inference/decisions"}, {http.MethodGet, "/v1/inference/models"}, {http.MethodPost, "/v1/inference/chat"}} {
		request := httptest.NewRequest(route[0], route[1], strings.NewReader(decisionBody))
		request.Header.Set("Content-Type", "application/json")
		recorder := httptest.NewRecorder()
		fixture.router.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusUnauthorized {
			t.Errorf("%s %s without a token = %d, want 401", route[0], route[1], recorder.Code)
		}
	}
	if fixture.provider.LastDecision().Model != "" {
		t.Fatal("an unauthenticated caller reached the provider")
	}
}

func TestDecisionsHappyPathLabelsUsageWithSessionOrganization(t *testing.T) {
	withOrganization := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ctx := authmw.WithAuth(r.Context(), authmw.AuthContext{UserID: testClerkUserID, ActiveOrganizationID: "org_signed"})
			next.ServeHTTP(w, r.WithContext(ctx))
		})
	}
	fixture := newInferenceFixture(t, withOrganization)
	noul := 0.97
	fixture.provider.DecideFunc = func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		return inference.DecisionResponse{ID: "gen-dec-1", Model: "typesafe/jev-1.13-20260917",
			Answers: map[string]inference.Answer{"safe": {Type: inference.QuestionNoul, Noul: &noul}}}, nil
	}
	response := fixture.do(http.MethodPost, "/v1/inference/decisions", decisionBody)
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var body inference.DecisionResponse
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || *body.Answers["safe"].Noul != 0.97 {
		t.Fatalf("body = %s (%v)", response.Body.String(), err)
	}
	entries := fixture.ledger.Entries()
	if len(entries) != 1 || entries[0].Owner.UserID != testClerkUserID || entries[0].Owner.OrganizationID != "org_signed" {
		t.Fatalf("ledger owner = %+v", entries)
	}
}

func TestDecisionsNeverTrustBodyOwnership(t *testing.T) {
	fixture := newInferenceFixture(t, testAuthentication)
	body := `{"model":"decide","organization_id":"org_other","state":"s","questions":{"a":{"type":"noul","instructions":"?"}}}`
	if response := fixture.do(http.MethodPost, "/v1/inference/decisions", body); response.Code != http.StatusBadRequest {
		t.Fatalf("unknown ownership field = %d, want 400", response.Code)
	}
	if response := fixture.do(http.MethodPost, "/v1/inference/decisions", `{"model":"openai/gpt-5","state":"s","questions":{"a":{"type":"noul","instructions":"?"}}}`); !strings.Contains(response.Body.String(), "model_not_allowed") {
		t.Fatalf("disallowed model = %d %s", response.Code, response.Body.String())
	}
	if fixture.provider.LastDecision().Model != "" {
		t.Fatal("the provider was called for a refused request")
	}
}

func TestInferenceErrorContract(t *testing.T) {
	cases := []struct {
		kind      inference.Kind
		status    int
		code      string
		retryable bool
		// retryAfter: a provider backoff hint is forwarded, rounded up to whole
		// seconds, on every retryable failure and never on a final one.
		retryAfter string
	}{
		{inference.KindInvalidRequest, 400, "invalid_request", false, ""},
		{inference.KindTooLarge, 413, "request_too_large", false, ""},
		{inference.KindRateLimited, 429, "rate_limited", true, "3"},
		{inference.KindQuotaExceeded, 429, "usage_limit_reached", false, ""},
		// The client is still connected, so the server stopped the call.
		{inference.KindCanceled, 503, "inference_unavailable", true, "3"},
		{inference.KindTimeout, 504, "inference_timeout", true, "3"},
		{inference.KindProviderCredentials, 502, "inference_unavailable", false, ""},
		{inference.KindForbidden, 502, "inference_declined", false, ""},
		{inference.KindModelUnavailable, 502, "inference_unavailable", false, ""},
		{inference.KindUpstreamRejected, 502, "inference_unavailable", false, ""},
		{inference.KindOutOfCredits, 503, "inference_unavailable", false, ""},
		{inference.KindUpstreamBusy, 503, "inference_unavailable", true, "3"},
		{inference.KindMeteringUnavailable, 503, "inference_unavailable", true, "3"},
		{inference.KindUpstreamFailure, 502, "inference_unavailable", true, "3"},
		{inference.KindNetwork, 502, "inference_unavailable", true, "3"},
		{inference.KindBadResponse, 502, "inference_unavailable", true, "3"},
		{inference.KindIdempotencyInProgress, 409, "idempotency_in_progress", true, "3"},
		{inference.KindIdempotencyOutcomeUnknown, 409, "idempotency_outcome_unknown", false, ""},
		{inference.KindIdempotencyMismatch, 422, "idempotency_key_reuse", false, ""},
		{inference.KindInternal, 500, "internal", false, ""},
	}
	for _, c := range cases {
		t.Run(string(c.kind), func(t *testing.T) {
			fixture := newInferenceFixture(t, testAuthentication)
			fixture.provider.DecideFunc = func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
				return inference.DecisionResponse{}, &inference.Error{Kind: c.kind, Status: 418, Upstream: upstreamLeak,
					RetryAfter: 2500 * time.Millisecond, Err: errors.New(upstreamLeak)}
			}
			response := fixture.do(http.MethodPost, "/v1/inference/decisions", decisionBody)
			var body struct {
				Error struct {
					Code      string `json:"code"`
					Message   string `json:"message"`
					RequestID string `json:"request_id"`
					Retryable bool   `json:"retryable"`
				} `json:"error"`
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if response.Code != c.status || body.Error.Code != c.code || body.Error.Retryable != c.retryable || body.Error.RequestID == "" {
				t.Fatalf("got %d %+v, want %d %s retryable=%v", response.Code, body.Error, c.status, c.code, c.retryable)
			}
			if got := response.Header().Get("Retry-After"); got != c.retryAfter {
				t.Fatalf("Retry-After = %q, want %q", got, c.retryAfter)
			}
			if strings.Contains(response.Body.String(), upstreamLeak) {
				t.Fatalf("provider detail leaked: %s", response.Body.String())
			}
		})
	}
}

func TestChatJSONAndModels(t *testing.T) {
	fixture := newInferenceFixture(t, testAuthentication)
	fixture.provider.ChatFunc = func(_ context.Context, request inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{ID: "gen-2", Model: request.Model,
			Message: inference.Message{Role: inference.RoleAssistant, Content: "pong"}}, nil
	}
	fixture.provider.ModelsFunc = func(context.Context) ([]inference.Model, error) {
		return []inference.Model{{ID: "anthropic/haiku"}, {ID: "openai/gpt-5"}}, nil
	}
	chat := fixture.do(http.MethodPost, "/v1/inference/chat", `{"model":"fast","messages":[{"role":"user","content":"ping"}]}`)
	if chat.Code != http.StatusOK || !strings.Contains(chat.Body.String(), `"content":"pong"`) {
		t.Fatalf("chat = %d %s", chat.Code, chat.Body.String())
	}
	models := fixture.do(http.MethodGet, "/v1/inference/models", "")
	var body struct {
		Models  []inference.Model `json:"models"`
		Aliases map[string]string `json:"aliases"`
	}
	if err := json.Unmarshal(models.Body.Bytes(), &body); err != nil || len(body.Models) != 1 ||
		body.Models[0].Ref != "openrouter:anthropic/haiku" || body.Aliases["decide"] != "openrouter:typesafe/jev-1.13" {
		t.Fatalf("models = %d %s", models.Code, models.Body.String())
	}
}
