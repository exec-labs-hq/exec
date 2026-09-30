package inference_test

import (
	"context"
	"errors"
	"io"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

var owner = inference.Owner{UserID: "user_a", OrganizationID: "org_a"}

// tokens builds usage with input and output token meters and a total cost.
func tokens(input, output int64, cost string) inference.Usage {
	usage := inference.Usage{Cost: cost}
	usage.Add(inference.MeterInputTokens, inference.UnitToken, input, "")
	usage.Add(inference.MeterOutputTokens, inference.UnitToken, output, "")
	return usage
}

func newGateway(t *testing.T, ledger inference.Ledger, providers ...inference.Provider) *inference.Gateway {
	t.Helper()
	registry, err := inference.NewRegistry(providers...)
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: ledger,
		Policy: inference.Policy{
			DefaultProvider: "alpha",
			Aliases:         map[string]string{"decide": "alpha:typesafe/jev-1.13", "fast": "alpha:anthropic/haiku"},
			Allowed:         []string{"alpha:typesafe/*", "alpha:anthropic/*", "beta:*"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	return gateway
}

func decision(model string) inference.DecisionRequest {
	return inference.DecisionRequest{Model: model, State: inference.Text("state"),
		Questions: map[string]inference.Question{"ok": {Type: inference.QuestionNoul, Instructions: inference.Text("Ok?")}}}
}

func TestDecideRoutesAliasAndMetersTheCall(t *testing.T) {
	provider := &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		return inference.DecisionResponse{ID: "gen-1", Model: "typesafe/jev-1.13-20260917",
			Usage: tokens(300, 20, "0.000015036")}, nil
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Decide: provider})

	if _, err := gateway.Decide(context.Background(), owner, decision("decide")); err != nil {
		t.Fatal(err)
	}
	if got := provider.LastDecision().Model; got != "typesafe/jev-1.13" {
		t.Fatalf("provider received model %q, want the resolved vendor ID", got)
	}
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled {
		t.Fatalf("entries = %+v, want one settled entry", entries)
	}
	e := entries[0]
	if e.Owner != owner || e.Operation != inference.OperationDecision || e.Provider != "alpha" || e.ModelRequested != "decide" {
		t.Fatalf("entry = %+v", e.LedgerEntry)
	}
	o := e.Outcome
	if o.Status != inference.OutcomeOK || o.Cost != inference.CostReported || o.ProviderRequestID != "gen-1" ||
		o.ModelResolved != "typesafe/jev-1.13-20260917" || o.Usage.Cost != "0.000015036" || o.Usage.Quantity(inference.MeterInputTokens) != 300 {
		t.Fatalf("outcome = %+v", o)
	}
}

func TestGatewayRejectsBeforeCallingProvider(t *testing.T) {
	called := false
	provider := &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		called = true
		return inference.DecisionResponse{}, nil
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger,
		inference.Provider{Name: "alpha", Decide: provider},
		inference.Provider{Name: "beta", Chat: &inferencetest.Provider{}})
	cases := map[inference.Kind]func() error{
		inference.KindModelNotAllowed: func() error {
			_, err := gateway.Decide(context.Background(), owner, decision("openai/gpt-5"))
			return err
		},
		inference.KindNotSupported: func() error {
			_, err := gateway.Decide(context.Background(), owner, decision("beta:model"))
			return err
		},
		inference.KindInvalidRequest: func() error {
			_, err := gateway.Decide(context.Background(), inference.Owner{}, decision("decide"))
			return err
		},
	}
	for kind, call := range cases {
		if got := inference.AsError(call()).Kind; got != kind {
			t.Errorf("kind = %s, want %s", got, kind)
		}
	}
	if called || len(ledger.Entries()) != 0 {
		t.Fatal("a refused request reached the provider or the ledger")
	}
}

func TestChatFallbacksStayOnOneProvider(t *testing.T) {
	provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{ID: "gen-3", Model: "anthropic/haiku"}, nil
	}}
	gateway := newGateway(t, &inferencetest.Ledger{},
		inference.Provider{Name: "alpha", Chat: provider}, inference.Provider{Name: "beta", Chat: &inferencetest.Provider{}})
	messages := []inference.Message{{Role: inference.RoleUser, Content: "hi"}}

	if _, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{
		Model: "fast", Fallbacks: []string{"anthropic/sonnet"}, Messages: messages}); err != nil {
		t.Fatal(err)
	}
	sent := provider.LastChat()
	if sent.Model != "anthropic/haiku" || len(sent.Fallbacks) != 1 || sent.Fallbacks[0] != "anthropic/sonnet" {
		t.Fatalf("provider received %+v", sent)
	}
	_, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{
		Model: "fast", Fallbacks: []string{"beta:other"}, Messages: messages})
	if inference.AsError(err).Kind != inference.KindInvalidRequest {
		t.Fatalf("cross-provider fallback error = %v", err)
	}
}

func TestChatStreamSettlesOnceWithUsage(t *testing.T) {
	stream := &inferencetest.Stream{Chunks: []inference.ChatChunk{
		{ID: "gen-4", Model: "anthropic/haiku-1", Delta: "Hel"},
		{Delta: "lo", FinishReason: "stop"},
		{Usage: ptr(tokens(5, 2, "0.00002"))},
		{Usage: ptr(tokens(99, 0, ""))},
	}}
	provider := &inferencetest.Provider{StreamFunc: func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
		return stream, nil
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Chat: provider})
	out, err := gateway.ChatStream(context.Background(), owner, inference.ChatRequest{
		Model: "fast", Messages: []inference.Message{{Role: inference.RoleUser, Content: "hi"}}})
	if err != nil {
		t.Fatal(err)
	}
	var text string
	for {
		chunk, err := out.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		text += chunk.Delta
	}
	if err := out.Close(); err != nil || !stream.Closed() || out.Close() != nil {
		t.Fatalf("close = %v, closed = %v", err, stream.Closed())
	}
	entries := ledger.Entries()
	if text != "Hello" || len(entries) != 1 {
		t.Fatalf("text=%q entries=%+v", text, entries)
	}
	if o := entries[0].Outcome; o.Status != inference.OutcomeOK || o.ProviderRequestID != "gen-4" ||
		o.ModelResolved != "anthropic/haiku-1" || o.Usage.Quantity(inference.MeterInputTokens) != 5 || o.Usage.Cost != "0.00002" {
		t.Fatalf("outcome = %+v; the first usage chunk settles the entry, later ones are ignored", o)
	}
}

func TestModelsFiltersAndDegrades(t *testing.T) {
	alpha := &inferencetest.Provider{ModelsFunc: func(context.Context) ([]inference.Model, error) {
		return []inference.Model{{ID: "typesafe/jev-1.13"}, {ID: "openai/gpt-5"}, {ID: "anthropic/haiku"}}, nil
	}}
	beta := &inferencetest.Provider{ModelsFunc: func(context.Context) ([]inference.Model, error) {
		return nil, &inference.Error{Kind: inference.KindUpstreamBusy}
	}}
	gateway := newGateway(t, &inferencetest.Ledger{},
		inference.Provider{Name: "alpha", Catalog: alpha}, inference.Provider{Name: "beta", Catalog: beta})
	models, err := gateway.Models(context.Background())
	if err != nil {
		t.Fatalf("one provider outage must degrade, not fail: %v", err)
	}
	if len(models) != 2 || models[0].Ref != "alpha:anthropic/haiku" || models[1].Ref != "alpha:typesafe/jev-1.13" || models[0].Provider != "alpha" {
		t.Fatalf("models = %+v", models)
	}

	onlyBeta := newGateway(t, &inferencetest.Ledger{},
		inference.Provider{Name: "alpha", Decide: &inferencetest.Provider{}}, inference.Provider{Name: "beta", Catalog: beta})
	if _, err := onlyBeta.Models(context.Background()); inference.AsError(err).Kind != inference.KindUpstreamBusy {
		t.Fatalf("all catalogs down error = %v", err)
	}
}

func ptr[T any](value T) *T { return &value }
