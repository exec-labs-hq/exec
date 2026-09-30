package inference_test

import (
	"context"
	"errors"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

var hello = []inference.Message{{Role: inference.RoleUser, Content: "hi"}}

// onlyEntry returns the single settled ledger entry, failing otherwise.
func onlyEntry(t *testing.T, ledger *inferencetest.Ledger) inferencetest.Entry {
	t.Helper()
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled {
		t.Fatalf("ledger entries = %+v, want exactly one settled entry", entries)
	}
	return entries[0]
}

func TestLedgerOutageRefusesTheCallBeforePaying(t *testing.T) {
	calls := 0
	provider := &inferencetest.Provider{
		DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
			calls++
			return inference.DecisionResponse{}, nil
		},
		ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
			calls++
			return inference.ChatResponse{}, nil
		},
		StreamFunc: func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
			calls++
			return &inferencetest.Stream{}, nil
		},
	}
	gateway := newGateway(t, &inferencetest.Ledger{BeginErr: errors.New("database down")},
		inference.Provider{Name: "alpha", Chat: provider, Decide: provider})
	_, decideErr := gateway.Decide(context.Background(), owner, decision("decide"))
	_, chatErr := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello})
	_, streamErr := gateway.ChatStream(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello})
	for _, err := range []error{decideErr, chatErr, streamErr} {
		if typed := inference.AsError(err); typed.Kind != inference.KindMeteringUnavailable || !typed.Retryable() {
			t.Errorf("error = %+v, want retryable metering_unavailable", typed)
		}
	}
	if calls != 0 {
		t.Fatalf("provider called %d times without a ledger entry", calls)
	}
}

func TestFailedCallsAreRecordedWithHonestCost(t *testing.T) {
	cases := []struct {
		name   string
		err    *inference.Error
		status inference.OutcomeStatus
		cost   inference.CostState
	}{
		{"refused 400", &inference.Error{Kind: inference.KindInvalidRequest, Status: 400}, inference.OutcomeError, inference.CostNone},
		{"rate limited 429", &inference.Error{Kind: inference.KindRateLimited, Status: 429}, inference.OutcomeError, inference.CostNone},
		{"timed out 408", &inference.Error{Kind: inference.KindTimeout, Status: 408}, inference.OutcomeError, inference.CostUnknown},
		{"provider 500", &inference.Error{Kind: inference.KindUpstreamFailure, Status: 500}, inference.OutcomeError, inference.CostUnknown},
		{"network", &inference.Error{Kind: inference.KindNetwork}, inference.OutcomeError, inference.CostUnknown},
		{"client left", &inference.Error{Kind: inference.KindCanceled}, inference.OutcomeCanceled, inference.CostUnknown},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			provider := &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
				return inference.DecisionResponse{}, c.err
			}}
			ledger := &inferencetest.Ledger{}
			gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Decide: provider})
			_, err := gateway.Decide(context.Background(), owner, decision("decide"))
			if typed := inference.AsError(err); typed.Kind != c.err.Kind || typed.Provider != "alpha" {
				t.Fatalf("error = %+v, want %s stamped with the provider", typed, c.err.Kind)
			}
			o := onlyEntry(t, ledger).Outcome
			if o.Status != c.status || o.Cost != c.cost || o.ErrorCode != string(c.err.Kind) {
				t.Fatalf("outcome = %+v, want status=%s cost=%s", o, c.status, c.cost)
			}
		})
	}
}

func TestSuccessWithoutReportedCostIsPending(t *testing.T) {
	provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{ID: "gen-5", Usage: tokens(3, 0, "")}, nil
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Chat: provider})
	if _, err := gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello}); err != nil {
		t.Fatal(err)
	}
	if o := onlyEntry(t, ledger).Outcome; o.Status != inference.OutcomeOK || o.Cost != inference.CostUnknown {
		t.Fatalf("outcome = %+v; a missing cost must be pending, never a guessed zero", o)
	}
}

func TestLedgerFinishFailureNeverFailsAPaidAnswer(t *testing.T) {
	provider := &inferencetest.Provider{DecideFunc: func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error) {
		return inference.DecisionResponse{ID: "gen-6"}, nil
	}}
	gateway := newGateway(t, &inferencetest.Ledger{FinishErr: errors.New("database down")},
		inference.Provider{Name: "alpha", Decide: provider})
	if _, err := gateway.Decide(context.Background(), owner, decision("decide")); err != nil {
		t.Fatalf("the entry stays pending, but the paid answer must still be returned: %v", err)
	}
}

func TestStreamEndingsAreAllRecorded(t *testing.T) {
	cases := []struct {
		name     string
		stream   *inferencetest.Stream
		consume  int // chunks to read before Close; -1 reads to the end
		status   inference.OutcomeStatus
		cost     inference.CostState
		wantKind inference.Kind
	}{
		{"closed early", &inferencetest.Stream{Chunks: []inference.ChatChunk{{ID: "gen-7", Delta: "a"}, {Delta: "b"}}},
			1, inference.OutcomeCanceled, inference.CostUnknown, ""},
		{"ended without usage", &inferencetest.Stream{Chunks: []inference.ChatChunk{{ID: "gen-7", Delta: "a"}}},
			-1, inference.OutcomeOK, inference.CostUnknown, ""},
		{"provider error after output", &inferencetest.Stream{Chunks: []inference.ChatChunk{{ID: "gen-7", Delta: "a"}},
			Err: &inference.Error{Kind: inference.KindInvalidRequest, Status: 400}},
			-1, inference.OutcomeError, inference.CostUnknown, inference.KindInvalidRequest},
		{"local failure", &inferencetest.Stream{Chunks: []inference.ChatChunk{{ID: "gen-7", Delta: "a"}}, Err: errors.New("socket reset")},
			-1, inference.OutcomeError, inference.CostUnknown, inference.KindInternal},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			provider := &inferencetest.Provider{StreamFunc: func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
				return c.stream, nil
			}}
			ledger := &inferencetest.Ledger{}
			gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Chat: provider})
			out, err := gateway.ChatStream(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello})
			if err != nil {
				t.Fatal(err)
			}
			var lastErr error
			for read := 0; c.consume < 0 || read < c.consume; read++ {
				if _, lastErr = out.Recv(); lastErr != nil {
					break
				}
			}
			if c.wantKind != "" {
				if typed := inference.AsError(lastErr); typed.Kind != c.wantKind || typed.Provider != "alpha" {
					t.Fatalf("stream error = %+v, want %s stamped with the provider", typed, c.wantKind)
				}
			}
			_ = out.Close()
			o := onlyEntry(t, ledger).Outcome
			if o.Status != c.status || o.Cost != c.cost || o.ProviderRequestID != "gen-7" {
				t.Fatalf("outcome = %+v, want status=%s cost=%s id=gen-7", o, c.status, c.cost)
			}
			if !c.stream.Closed() {
				t.Fatal("provider stream was not closed")
			}
		})
	}
}

func TestStreamThatCannotStartIsRecorded(t *testing.T) {
	provider := &inferencetest.Provider{StreamFunc: func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
		return nil, &inference.Error{Kind: inference.KindRateLimited, Status: 429}
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Chat: provider})
	if _, err := gateway.ChatStream(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello}); err == nil {
		t.Fatal("expected the stream to fail")
	}
	if o := onlyEntry(t, ledger).Outcome; o.Status != inference.OutcomeError || o.Cost != inference.CostNone {
		t.Fatalf("outcome = %+v", o)
	}
}

// A provider error inside a stream arrives after the call was accepted (HTTP
// 200), so the model may have run: even a 4xx code there is never "free".
func TestMidStreamRefusalIsNeverFree(t *testing.T) {
	provider := &inferencetest.Provider{StreamFunc: func(context.Context, inference.ChatRequest) (inference.ChatStream, error) {
		return &inferencetest.Stream{Err: &inference.Error{Kind: inference.KindInvalidRequest, Status: 400}}, nil
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Chat: provider})
	out, err := gateway.ChatStream(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := out.Recv(); inference.AsError(err).Kind != inference.KindInvalidRequest {
		t.Fatalf("Recv error = %v", err)
	}
	_ = out.Close()
	if o := onlyEntry(t, ledger).Outcome; o.Status != inference.OutcomeError || o.Cost != inference.CostUnknown {
		t.Fatalf("outcome = %+v, want error with cost unknown", o)
	}
}

// A call that failed never resolved a model; recording the requested one as
// resolved would be a guess, and wrong whenever fallbacks were in play.
func TestFailedCallRecordsNoResolvedModel(t *testing.T) {
	provider := &inferencetest.Provider{ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
		return inference.ChatResponse{}, &inference.Error{Kind: inference.KindUpstreamFailure, Status: 500}
	}}
	ledger := &inferencetest.Ledger{}
	gateway := newGateway(t, ledger, inference.Provider{Name: "alpha", Chat: provider})
	_, _ = gateway.Chat(context.Background(), owner, inference.ChatRequest{Model: "fast", Messages: hello})
	if o := onlyEntry(t, ledger).Outcome; o.ModelResolved != "" {
		t.Fatalf("model_resolved = %q, want empty for a call that never resolved one", o.ModelResolved)
	}
}
