package inference_test

import (
	"bytes"
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func blobGateway(t *testing.T, provider *inferencetest.Images, idem *inferencetest.IdempotencyStore, blobs inference.MediaBlobStore) *inference.Gateway {
	t.Helper()
	return blobGatewayWithMode(t, provider, idem, blobs, false)
}

func blobGatewayWithMode(t *testing.T, provider *inferencetest.Images, idem *inferencetest.IdempotencyStore, blobs inference.MediaBlobStore, readOnly bool) *inference.Gateway {
	t.Helper()
	registry, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Images: provider, ImageCatalog: provider})
	if err != nil {
		t.Fatal(err)
	}
	gateway, err := inference.NewGateway(inference.GatewayConfig{
		Registry: registry, Policy: inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*"}},
		Ledger: &inferencetest.Ledger{}, Idempotency: idem, MediaBlobs: blobs, ReadOnlyMediaBlobs: readOnly,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gateway.Stop)
	return gateway
}

func pngProvider(calls *atomic.Int32) *inferencetest.Images {
	return &inferencetest.Images{
		Catalog: func(context.Context) ([]inference.ImageModel, error) {
			return []inference.ImageModel{inferencetest.ImageModel()}, nil
		},
		Generate: func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
			calls.Add(1)
			return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
		},
	}
}

var blobOwner = inference.Owner{UserID: "verified-user"}

const blobKey = "generation-key-12345"

func TestImagesAreStoredBeforeTheRecordAndReplayIsIdentical(t *testing.T) {
	var calls atomic.Int32
	idem, blobs := &inferencetest.IdempotencyStore{}, &inferencetest.MediaBlobs{}
	gateway := blobGateway(t, pngProvider(&calls), idem, blobs)
	first, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || replayed || len(first.Images) != 2 || first.Images[0].B64 != inferencetest.PNG {
		t.Fatalf("the caller still gets the full answer: %#v replay=%v err=%v", first, replayed, err)
	}
	if blobs.Puts() != 2 {
		t.Fatalf("both images are stored, got %d", blobs.Puts())
	}
	recorded := idem.Responses()
	if len(recorded) != 1 || bytes.Contains(recorded[0], []byte(inferencetest.PNG)) {
		t.Fatalf("the record names the bytes and does not carry them: %s", recorded)
	}
	second, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || !replayed || calls.Load() != 2 {
		t.Fatalf("replay=%v err=%v calls=%d (a replay never buys again)", replayed, err, calls.Load())
	}
	if second.ID != first.ID || second.CostUSD != first.CostUSD || len(second.Images) != 2 ||
		second.Images[0] != first.Images[0] || second.Images[1] != first.Images[1] {
		t.Fatalf("replay differs from the first answer:\n%#v\n%#v", first, second)
	}
}

func TestAFailingBlobStoreNeverLosesAPaidResult(t *testing.T) {
	var calls atomic.Int32
	idem := &inferencetest.IdempotencyStore{}
	gateway := blobGateway(t, pngProvider(&calls), idem, &inferencetest.MediaBlobs{PutErr: errors.New("storage down")})
	first, _, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || len(first.Images) != 2 {
		t.Fatalf("first=%#v err=%v", first, err)
	}
	recorded := idem.Responses()
	if len(recorded) != 1 || !bytes.Contains(recorded[0], []byte(inferencetest.PNG)) {
		t.Fatalf("the answer falls back to the inline record: %s", recorded)
	}
	second, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || !replayed || len(second.Images) != 2 || calls.Load() != 2 {
		t.Fatalf("replay=%v err=%v calls=%d", replayed, err, calls.Load())
	}
}

func TestAnInlineRecordFromAnEarlierVersionReplaysWhileBlobsAreOn(t *testing.T) {
	var calls atomic.Int32
	idem := &inferencetest.IdempotencyStore{}
	before := blobGateway(t, pngProvider(&calls), idem, nil)
	first, _, err := before.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil {
		t.Fatal(err)
	}
	after := blobGateway(t, pngProvider(&calls), idem, &inferencetest.MediaBlobs{})
	second, replayed, err := after.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || !replayed || second.ID != first.ID || len(second.Images) != 2 || calls.Load() != 2 {
		t.Fatalf("replay=%v err=%v calls=%d", replayed, err, calls.Load())
	}
}

func TestMissingBlobsOnReplayFailLoudlyAndNeverBuyAgain(t *testing.T) {
	var calls atomic.Int32
	idem, blobs := &inferencetest.IdempotencyStore{}, &inferencetest.MediaBlobs{}
	gateway := blobGateway(t, pngProvider(&calls), idem, blobs)
	if _, _, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest()); err != nil {
		t.Fatal(err)
	}
	blobs.Forget()
	_, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if replayed || inference.AsError(err).Kind != inference.KindInternal || calls.Load() != 2 {
		t.Fatalf("replayed=%v err=%v calls=%d", replayed, err, calls.Load())
	}
	// A restart that does not have the store configured reads the same record the same way.
	restarted := blobGateway(t, pngProvider(&calls), idem, nil)
	if _, _, err := restarted.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest()); inference.AsError(err).Kind != inference.KindInternal || calls.Load() != 2 {
		t.Fatalf("err=%v calls=%d", err, calls.Load())
	}
}

func TestAPartialBatchKeepsItsImagesInTheStoreAndReplaysWithoutRepurchase(t *testing.T) {
	var calls atomic.Int32
	provider := pngProvider(&calls)
	provider.Generate = func(context.Context, inference.ImageRequest) (inference.ImageResult, error) {
		if calls.Add(1) == 1 {
			return inference.ImageResult{Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}}, Usage: inference.Usage{Cost: "0.13"}}, nil
		}
		return inference.ImageResult{}, &inference.Error{Kind: inference.KindQuotaExceeded}
	}
	idem, blobs := &inferencetest.IdempotencyStore{}, &inferencetest.MediaBlobs{}
	gateway := blobGateway(t, provider, idem, blobs)
	first, _, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || len(first.Images) != 1 || first.Status != "partial" || blobs.Puts() != 1 {
		t.Fatalf("first=%#v err=%v puts=%d", first, err, blobs.Puts())
	}
	second, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || !replayed || second.Status != "partial" || second.Requested != 2 || len(second.Images) != 1 || calls.Load() != 2 {
		t.Fatalf("second=%#v replay=%v err=%v calls=%d", second, replayed, err, calls.Load())
	}
}

func TestReadOnlyMediaBlobsReplaysManifestsAndRecordsNewPurchasesInline(t *testing.T) {
	var calls atomic.Int32
	idem, blobs := &inferencetest.IdempotencyStore{}, &inferencetest.MediaBlobs{}
	writer := blobGatewayWithMode(t, pngProvider(&calls), idem, blobs, false)
	written, _, err := writer.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || blobs.Puts() != 2 {
		t.Fatalf("writer err=%v puts=%d", err, blobs.Puts())
	}
	rollback := blobGatewayWithMode(t, pngProvider(&calls), idem, blobs, true)
	replayedResp, replayed, err := rollback.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || !replayed || replayedResp.ID != written.ID || len(replayedResp.Images) != 2 || calls.Load() != 2 {
		t.Fatalf("rollback manifest replay=%v resp=%#v err=%v calls=%d", replayed, replayedResp, err, calls.Load())
	}
	const rollbackKey = "generation-key-rollback-inline"
	fresh, replayed, err := rollback.GenerateImageOnce(context.Background(), blobOwner, rollbackKey, imageRequest())
	if err != nil || replayed || len(fresh.Images) != 2 || calls.Load() != 4 {
		t.Fatalf("rollback fresh=%#v replay=%v err=%v calls=%d", fresh, replayed, err, calls.Load())
	}
	if blobs.Puts() != 2 {
		t.Fatalf("read-only blob store must not write new blobs, got puts=%d", blobs.Puts())
	}
	recorded := idem.Responses()
	if len(recorded) != 2 || bytes.Contains(recorded[0], []byte(inferencetest.PNG)) || !bytes.Contains(recorded[1], []byte(inferencetest.PNG)) {
		t.Fatalf("read-only mode must keep manifest first and record new purchases inline: %d records", len(recorded))
	}
	blobs.Forget()
	again, replayed, err := rollback.GenerateImageOnce(context.Background(), blobOwner, rollbackKey, imageRequest())
	if err != nil || !replayed || again.ID != fresh.ID || len(again.Images) != 2 || calls.Load() != 4 {
		t.Fatalf("inline replay=%v err=%v calls=%d", replayed, err, calls.Load())
	}
}

func TestCorruptedBlobsOnReplayFailLoudlyAndNeverBuyAgain(t *testing.T) {
	var calls atomic.Int32
	idem, blobs := &inferencetest.IdempotencyStore{}, &inferencetest.MediaBlobs{}
	gateway := blobGateway(t, pngProvider(&calls), idem, blobs)
	if _, _, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest()); err != nil {
		t.Fatal(err)
	}
	blobs.Tamper(1)
	_, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if replayed || inference.AsError(err).Kind != inference.KindInternal || calls.Load() != 2 {
		t.Fatalf("tampered replay=%v err=%v calls=%d", replayed, err, calls.Load())
	}
}

func TestPersistImagesUsesDetachedBoundedBudgetWhenCallDeadlineExpires(t *testing.T) {
	t.Cleanup(inference.WithImageCallBudget(30 * time.Millisecond))
	var calls atomic.Int32
	provider := &inferencetest.Images{
		Catalog: func(context.Context) ([]inference.ImageModel, error) {
			return []inference.ImageModel{inferencetest.ImageModel()}, nil
		},
		Generate: func(ctx context.Context, _ inference.ImageRequest) (inference.ImageResult, error) {
			<-ctx.Done()
			calls.Add(1)
			return inference.ImageResult{
				Images: []inference.ImageData{{MediaType: "image/png", B64: inferencetest.PNG}},
				Usage:  inference.Usage{Cost: "0.13"},
			}, nil
		},
	}
	idem, blobs := &inferencetest.IdempotencyStore{}, &inferencetest.MediaBlobs{}
	gateway := blobGateway(t, provider, idem, blobs)
	first, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || replayed || len(first.Images) != 2 {
		t.Fatalf("first=%#v replay=%v err=%v", first, replayed, err)
	}
	if blobs.Puts() != 2 {
		t.Fatalf("persistImages aborted on expired callCtx instead of using detached settle budget: puts=%d", blobs.Puts())
	}
	deadline, ok := blobs.LastPutDeadline()
	if !ok {
		t.Fatal("persistImages must bound blob writes with a deadline")
	}
	if remaining := time.Until(deadline); remaining <= time.Second || remaining > 10*time.Second {
		t.Fatalf("persistImages deadline remaining=%v, want bounded settleTimeout (<=10s, >1s)", remaining)
	}
	recorded := idem.Responses()
	if len(recorded) != 1 || bytes.Contains(recorded[0], []byte(inferencetest.PNG)) {
		t.Fatalf("expected manifest record without inline PNG: %s", recorded)
	}
	second, replayed, err := gateway.GenerateImageOnce(context.Background(), blobOwner, blobKey, imageRequest())
	if err != nil || !replayed || len(second.Images) != 2 || calls.Load() != 2 {
		t.Fatalf("replay=%v len=%d err=%v calls=%d", replayed, len(second.Images), err, calls.Load())
	}
}
