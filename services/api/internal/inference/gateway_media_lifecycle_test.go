package inference_test

import (
	"context"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestCanvasImagesCallerDisconnectStillRecordsReplay(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	},
		Generate: func(ctx context.Context, _ inference.ImageRequest) (inference.ImageResult, error) {
			close(entered)
			select {
			case <-release:
			case <-ctx.Done():
				return inference.ImageResult{}, ctx.Err()
			}
			return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
		}}
	gateway := imageGateway(t, provider, &inferencetest.Ledger{})
	request := imageRequest()
	request.N = 1
	owner := inference.Owner{UserID: "verified"}
	ctx, cancel := context.WithCancel(context.Background())
	result := make(chan error, 1)
	go func() {
		_, _, err := gateway.GenerateImageOnce(ctx, owner, "generation-disconnect-123", request)
		result <- err
	}()
	<-entered
	cancel()
	close(release)
	if err := <-result; err != nil {
		t.Fatalf("disconnect cut off paid purchase: %v", err)
	}
	_, replayed, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-disconnect-123", request)
	if err != nil || !replayed {
		t.Fatalf("paid answer not replayed: %v", err)
	}
}

func TestCanvasImagesAdapterPanicSettlesUnknown(t *testing.T) {
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			panic("private provider detail")
		}}
	ledger := &inferencetest.Ledger{}
	gateway := imageGateway(t, provider, ledger)
	request := imageRequest()
	request.N = 1
	_, _, err := gateway.GenerateImageOnce(context.Background(), inference.Owner{UserID: "verified"}, "generation-panic-key-123", request)
	if inference.AsError(err).Kind != inference.KindInternal {
		t.Fatalf("panic outcome=%v", err)
	}
	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled || entries[0].Outcome.Cost != inference.CostUnknown {
		t.Fatalf("panic left ledger pending: %#v", entries)
	}
}

func TestCanvasImagesShutdownSettlesEveryOutput(t *testing.T) {
	entered := make(chan struct{}, 2)
	provider := &inferencetest.Images{Catalog: func(context.Context) ([]inference.ImageModel, error) {
		return []inference.ImageModel{inferencetest.ImageModel()}, nil
	}, Generate: func(ctx context.Context, _ inference.ImageRequest) (inference.ImageResult, error) {
		entered <- struct{}{}
		<-ctx.Done()
		return inference.ImageResult{}, ctx.Err()
	}}
	ledger := &inferencetest.Ledger{}
	gateway := imageGateway(t, provider, ledger)
	owner := inference.Owner{UserID: "verified"}
	result := make(chan error, 1)
	go func() {
		_, _, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-stopping-key", imageRequest())
		result <- err
	}()
	for range 2 {
		select {
		case <-entered:
		case <-time.After(2 * time.Second):
			t.Fatal("fanout never entered provider")
		}
	}
	gateway.Stop()
	select {
	case err := <-result:
		if inference.AsError(err).Kind != inference.KindCanceled {
			t.Fatalf("shutdown failure=%v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("shutdown stranded purchase")
	}
	for _, entry := range ledger.Entries() {
		if !entry.Settled || entry.Outcome.Status != inference.OutcomeCanceled || entry.Outcome.Cost != inference.CostUnknown {
			t.Fatalf("shutdown stranded ledger: %#v", entry)
		}
	}
	_, _, err := gateway.GenerateImageOnce(context.Background(), owner, "generation-stopping-key", imageRequest())
	if inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown {
		t.Fatalf("shutdown forgot paid claim: %v", err)
	}
}
