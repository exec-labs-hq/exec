package inference_test

import (
	"context"
	"strings"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/usage"
)

type pcmRecognizer func(context.Context, string, []byte, string) (string, inference.Usage, error)

func (f pcmRecognizer) TranscribePCM(ctx context.Context, model string, pcm []byte, lang string) (string, inference.Usage, error) {
	return f(ctx, model, pcm, lang)
}

func TestDictationNeverCallsProviderWithoutLedger(t *testing.T) {
	gw := newDictationGateway(t, usage.NewRepository(nil), func(context.Context, string, []byte, string) (string, inference.Usage, error) {
		t.Fatal("no paid call may begin without durable accounting")
		return "", inference.Usage{}, nil
	})
	gw.TranscribeDictation(context.Background(), inference.Owner{UserID: "local"}, "test:transcribe", []byte{1, 2}, "",
		func(text string, err error) {
			if err == nil || inference.AsError(err).Kind != inference.KindMeteringUnavailable || text != "" {
				t.Fatalf("expected fail-closed accounting, got %s (%v)", text, err)
			}
		})
}

func TestDictationOversizedOutputKeepsReportedCostAndSettlesError(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	gw := newDictationGateway(t, ledger, func(context.Context, string, []byte, string) (string, inference.Usage, error) {
		return strings.Repeat("x", 65<<10), inference.Usage{Cost: "0.02"}, nil
	})
	gw.TranscribeDictation(context.Background(), inference.Owner{UserID: "local"}, "test:transcribe", []byte{1, 2}, "",
		func(text string, err error) {
			if err == nil || inference.AsError(err).Kind != inference.KindBadResponse || text != "" {
				t.Fatalf("oversized output leaked to the result: %d bytes (%v)", len(text), err)
			}
		})
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled || entries[0].Outcome.Status != inference.OutcomeError ||
		entries[0].Outcome.Cost != inference.CostReported || entries[0].Outcome.Usage.Cost != "0.02" {
		t.Fatalf("failed result did not settle the real charge: %+v", entries)
	}
}

func newDictationGateway(t *testing.T, ledger inference.Ledger, provider pcmRecognizer) *inference.Gateway {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "test", Dictation: provider})
	if err != nil {
		t.Fatal(err)
	}
	gw, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Ledger: ledger, Policy: inference.Policy{Allowed: []string{"test:transcribe"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gw.Stop)
	return gw
}
