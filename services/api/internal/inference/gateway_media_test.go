package inference_test

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func imageGateway(t *testing.T, provider *inferencetest.Images, ledger inference.Ledger) *inference.Gateway {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Images: provider, ImageCatalog: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{Registry: registry, Policy: inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*"}}, Ledger: ledger, Idempotency: &inferencetest.IdempotencyStore{}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	return gateway
}

func imageRequest() inference.ImageRequest {
	return inference.ImageRequest{Model: "openrouter:google/gemini-3-pro-image", Prompt: "sunrise", N: 2}
}

func TestCanvasImagesGatewayBatchReplay(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	var calls atomic.Int32
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	},
		Generate: func(_ context.Context, r inference.ImageRequest) (inference.ImageResult, error) {
			calls.Add(1)
			if len(ledger.Entries()) != 2 || r.N != 1 || r.Model != "google/gemini-3-pro-image" {
				t.Error("batch must be fully admitted with provider n=1")
			}
			return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
		}}
	gateway := imageGateway(t, provider, ledger)
	owner := inference.Owner{UserID: "verified-user"}
	first, replayed, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-key-12345", imageRequest())
	if err != nil || replayed || first.CostUSD != "0.26" || len(first.Images) != 2 {
		t.Fatalf("first=%#v replay=%v err=%v", first, replayed, err)
	}
	second, replayed, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-key-12345", imageRequest())
	if err != nil || !replayed || second.ID != first.ID || calls.Load() != 2 {
		t.Fatalf("replay=%v response=%#v err=%v calls=%d", replayed, second, err, calls.Load())
	}
	for _, entry := range ledger.Entries() {
		if entry.Operation != inference.OperationImage || entry.EstimatedCostUSD != "0.1344" || !entry.Settled || entry.Outcome.Usage.Cost != "0.13" {
			t.Fatalf("ledger=%#v", entry)
		}
	}
	changed := imageRequest()
	changed.Prompt = "different"
	_, _, err = gateway.GenerateImageOnce(context.Background(), owner, "generation-key-12345", changed)
	if inference.AsError(err).Kind != inference.KindIdempotencyMismatch {
		t.Fatalf("changed-key error=%v", err)
	}
}

func TestCanvasImagesGatewayPartialResultReplaysWithoutRepurchase(t *testing.T) {
	var calls atomic.Int32
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			if calls.Add(1) == 1 {
				return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
			}
			return inference.ImageResult{}, &inference.Error{Kind: inference.KindQuotaExceeded}
		}}
	ledger := &inferencetest.Ledger{}
	gateway := imageGateway(t, provider, ledger)
	owner := inference.Owner{UserID: "verified-user"}
	first, replayed, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-key-12345", imageRequest())
	if err != nil || replayed || len(first.Images) != 1 || first.CostUSD != "0.13" {
		t.Fatalf("partial result=%#v replay=%v err=%v", first, replayed, err)
	}
	encoded, _ := json.Marshal(first)
	var fields map[string]any
	_ = json.Unmarshal(encoded, &fields)
	if fields["status"] != "partial" || fields["requested"] != float64(2) || fields["failure_code"] != string(inference.KindQuotaExceeded) {
		t.Fatalf("partial evidence missing: %s", encoded)
	}
	second, replayed, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-key-12345", imageRequest())
	if err != nil || !replayed || len(second.Images) != 1 || second.ID != first.ID || calls.Load() != 2 {
		t.Fatalf("retry=%v calls=%d", err, calls.Load())
	}
	known := 0
	for _, entry := range ledger.Entries() {
		if entry.Outcome.Usage.Cost == "0.13" {
			known++
		}
	}
	if known != 1 {
		t.Fatal("known partial charge was lost")
	}
}

func TestCanvasImagesGatewayBudgetBeforeProvider(t *testing.T) {
	var calls atomic.Int32
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	}, Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
		calls.Add(1)
		return inference.ImageResult{}, errors.New("should not buy")
	}}
	gateway := imageGateway(t, provider, &inferencetest.Ledger{BeginErr: &inference.Error{Kind: inference.KindQuotaExceeded}})
	_, _, err := gateway.GenerateImageOnce(context.Background(), inference.Owner{UserID: "verified"}, "generation-key-12345", imageRequest())
	if inference.AsError(err).Kind != inference.KindQuotaExceeded || calls.Load() != 0 {
		t.Fatalf("quota=%v calls=%d", err, calls.Load())
	}
}

func TestCanvasImagesMalformedPaidOutputRetainsReportedCharge(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			return inference.ImageResult{Usage: inference.Usage{Cost: "0.13"}}, nil
		}}
	gateway := imageGateway(t, provider, ledger)
	request := imageRequest()
	request.N = 1
	_, _, err := gateway.GenerateImageOnce(context.Background(), inference.Owner{UserID: "verified"}, "generation-paid-bad-output", request)
	if inference.AsError(err).Kind != inference.KindBadResponse {
		t.Fatalf("failure=%v", err)
	}
	entries := ledger.Entries()
	if len(entries) != 1 || entries[0].Outcome.Cost != inference.CostReported || entries[0].Outcome.Usage.Cost != "0.13" {
		t.Fatalf("known provider charge was lost: %#v", entries)
	}
}

func TestCanvasImagesChargedFailureCannotRepurchase(t *testing.T) {
	var calls atomic.Int32
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	}, Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
		calls.Add(1)
		return inference.ImageResult{Usage: inference.Usage{Cost: "0.13"}}, &inference.Error{Kind: inference.KindQuotaExceeded}
	}}
	ledger := &inferencetest.Ledger{}
	gateway := imageGateway(t, provider, ledger)
	request := imageRequest()
	request.N = 1
	owner := inference.Owner{UserID: "verified"}
	_, _, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-charged-failure", request)
	if inference.AsError(err).Kind != inference.KindQuotaExceeded {
		t.Fatalf("original failure=%v", err)
	}
	_, _, err = gateway.GenerateImageOnce(context.Background(), owner, "generation-charged-failure", request)
	if inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown || calls.Load() != 1 {
		t.Fatalf("charged failure repurchased: err=%v calls=%d", err, calls.Load())
	}
}

func TestCanvasImagesPartialCostIncludesFailedChargesAndLeavesUncertaintyUnknown(t *testing.T) {
	for _, scenario := range []struct {
		name string
		cost string
		kind inference.Kind
		want string
	}{
		{"charged failure", "0.20", inference.KindQuotaExceeded, "0.33"},
		{"unknown purchase", "", inference.KindTimeout, ""},
		{"known zero charge", "0", inference.KindQuotaExceeded, "0.13"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			var calls atomic.Int32
			provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
				return []inference.ImageModel{inferencetest.ImageModel()}, nil
			}, Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
				if calls.Add(1) == 1 {
					return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
				}
				return inference.ImageResult{Usage: inference.Usage{Cost: scenario.cost}}, &inference.Error{Kind: scenario.kind}
			}}
			gateway := imageGateway(t, provider, &inferencetest.Ledger{})
			owner := inference.Owner{UserID: "verified-user"}
			result, _, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-partial-cost", imageRequest())
			if err != nil || result.Status != "partial" || result.CostUSD != scenario.want {
				t.Fatalf("response=%#v err=%v", result, err)
			}
			replayed, replay, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-partial-cost", imageRequest())
			if err != nil || !replay || replayed.CostUSD != scenario.want || calls.Load() != 2 {
				t.Fatalf("replay=%#v err=%v calls=%d", replayed, err, calls.Load())
			}
		})
	}
}
