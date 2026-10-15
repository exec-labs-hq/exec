package inference_test

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

type partialImageLedger struct {
	inferencetest.Ledger
	begin int
}

func (l *partialImageLedger) Begin(ctx context.Context, entry inference.LedgerEntry) error {
	l.begin++
	if l.begin == 2 {
		return &inference.Error{Kind: inference.KindRateLimited}
	}
	return l.Ledger.Begin(ctx, entry)
}

func TestCanvasImagesSecondAdmissionFailureBuysNothing(t *testing.T) {
	var calls atomic.Int32
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	}, Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
		calls.Add(1)
		return inference.ImageResult{}, nil
	}}
	ledger := &partialImageLedger{}
	gateway := imageGateway(t, provider, ledger)
	_, _, err := gateway.GenerateImageOnce(context.Background(), inference.Owner{UserID: "verified"}, "generation-partial-admit", imageRequest())
	if inference.AsError(err).Kind != inference.KindRateLimited || calls.Load() != 0 {
		t.Fatalf("partial admission bought images: err=%v calls=%d", err, calls.Load())
	}
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled || entries[0].Outcome.Cost != inference.CostNone {
		t.Fatalf("unused reservation not released: %#v", entries)
	}
}
