package inference_test

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestCanvasImagesFailedResultWithOutputHasUnknownCharge(t *testing.T) {
	for _, test := range []struct {
		name   string
		images []inference.ImageData
		cost   string
	}{
		{name: "output without cost", images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}},
		{name: "output with malformed cost", images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, cost: "invalid"},
		{name: "malformed cost without output", cost: "invalid"},
	} {
		t.Run(test.name, func(t *testing.T) {
			assertFailedImageEvidence(t, test.images, test.cost)
		})
	}
}

func assertFailedImageEvidence(t *testing.T, images []inference.ImageData, cost string) {
	t.Helper()
	var calls atomic.Int32
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	}, Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
		calls.Add(1)
		return inference.ImageResult{Images: images, Usage: inference.Usage{Cost: cost}},
			&inference.Error{Kind: inference.KindForbidden, Status: 403}
	}}
	ledger := &inferencetest.Ledger{}
	gateway := imageGateway(t, provider, ledger)
	request := imageRequest()
	request.N = 1
	owner := inference.Owner{UserID: "verified"}
	_, _, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-output-error", request)
	if inference.AsError(err).Kind != inference.KindForbidden {
		t.Fatalf("failed output error=%v", err)
	}
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled || entries[0].Outcome.Cost != inference.CostUnknown {
		t.Fatalf("output evidence was recorded as an unbought call: %#v", entries)
	}
	_, _, err = gateway.GenerateImageOnce(context.Background(), owner, "generation-output-error", request)
	if inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown || calls.Load() != 1 {
		t.Fatalf("failed paid output was sent again: err=%v calls=%d", err, calls.Load())
	}
}
