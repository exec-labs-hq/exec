package inference_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"io"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func TestLyriaSSEReaderDistinguishesCompletionFromTruncationAndPreservesFinalChunkCost(t *testing.T) {
	mp3Chunk := base64.StdEncoding.EncodeToString([]byte("ID3\x03\x00\x00\x00\x00\x00\x00mp3payload"))

	// 1. Premature EOF after audio chunk without [DONE] or finish_reason must fail, never return clean EOF.
	truncated := `data: {"id":"gen-cut","model":"google/lyria-3-pro-preview","choices":[{"index":0,"delta":{"audio":{"data":"` + mp3Chunk + `"}},"finish_reason":null}]}` + "\n\n"
	rCut, err := inference.NewLyriaSSEReader(io.NopCloser(strings.NewReader(truncated)), "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader: %v", err)
	}
	_, copyErr := io.CopyBuffer(io.Discard, rCut, make([]byte, 32*1024))
	_ = rCut.Close()
	if copyErr == nil || inference.AsError(copyErr).Kind != inference.KindNetwork {
		t.Fatalf("premature SSE EOF err = %v, want KindNetwork", copyErr)
	}

	// 2. Mid-line JSON truncation even after finish_reason must fail.
	midLineCut := `data: {"id":"gen-cut2","choices":[{"index":0,"delta":{"audio":{"data":"` + mp3Chunk + `"}},"finish_reason":"stop"}]}` + "\n\n" +
		`data: {"id":"gen-cut2","choices":[],"usage":{"cost":0.08`
	rMid, err := inference.NewLyriaSSEReader(io.NopCloser(strings.NewReader(midLineCut)), "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader mid-line: %v", err)
	}
	_, midErr := io.CopyBuffer(io.Discard, rMid, make([]byte, 32*1024))
	_ = rMid.Close()
	if midErr == nil {
		t.Fatal("expected error on truncated trailing SSE JSON line, got nil")
	}

	// 3. Terminal finish_reason followed by final n==0 usage chunk (choices: [], choices: null, or empty audio.data)
	// preserves usage.Cost even without data: [DONE].
	for _, tc := range []struct {
		name string
		tail string
		cost string
	}{
		{
			name: "finish_reason chunk then choices empty usage chunk without DONE",
			tail: `data: {"id":"gen-ok-1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}` + "\n\n" +
				`data: {"id":"gen-ok-1","model":null,"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"cost":0.08}}` + "\n\n",
			cost: "0.08",
		},
		{
			name: "choices null usage chunk with DONE",
			tail: `data: {"id":"gen-ok-2","choices":null,"usage":{"prompt_tokens":10,"completion_tokens":0,"cost":0.12}}` + "\n\ndata: [DONE]\n\n",
			cost: "0.12",
		},
		{
			name: "empty audio.data string on final chunk with usage cost zero",
			tail: `data: {"id":"gen-ok-3","choices":[{"index":0,"delta":{"audio":{"data":""}},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":0,"cost":0}}` + "\n\n",
			cost: "0",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := `data: {"id":"gen-start","model":"google/lyria-3-pro-preview","choices":[{"index":0,"delta":{"audio":{"data":"` + mp3Chunk + `"}}}]}` + "\n\n" + tc.tail
			reader, err := inference.NewLyriaSSEReader(io.NopCloser(strings.NewReader(raw)), "openrouter", "google/lyria-3-pro-preview")
			if err != nil {
				t.Fatalf("new reader: %v", err)
			}
			defer reader.Close()
			var got bytes.Buffer
			if _, err := io.CopyBuffer(&got, reader, make([]byte, 32*1024)); err != nil {
				t.Fatalf("copy: %v", err)
			}
			if got.String() != "ID3\x03\x00\x00\x00\x00\x00\x00mp3payload" {
				t.Fatalf("decoded = %q", got.String())
			}
			if reader.Usage().Cost != tc.cost {
				t.Fatalf("usage.Cost = %q, want %q", reader.Usage().Cost, tc.cost)
			}
		})
	}

	// 4. finish_reason "error" must fail rather than completing cleanly.
	errReason := `data: {"id":"gen-err","choices":[{"index":0,"delta":{"audio":{"data":"` + mp3Chunk + `"}},"finish_reason":"error"}]}` + "\n\ndata: [DONE]\n\n"
	rErr, err := inference.NewLyriaSSEReader(io.NopCloser(strings.NewReader(errReason)), "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader: %v", err)
	}
	_, copyErr = io.CopyBuffer(io.Discard, rErr, make([]byte, 32*1024))
	_ = rErr.Close()
	if inference.AsError(copyErr).Kind != inference.KindUpstreamFailure {
		t.Fatalf("finish_reason=error got %v, want KindUpstreamFailure", copyErr)
	}
}

func TestGatewayAudioRejectsUnsupportedFormatsTruncatedSSEAndPreservesSettlements(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	var mode atomic.Int32
	mp3Chunk := base64.StdEncoding.EncodeToString([]byte("ID3\x03\x00\x00\x00\x00\x00\x00mp3payload"))
	oggChunk := base64.StdEncoding.EncodeToString([]byte("OggS\x00\x02\x00\x00\x00\x00"))

	fake := &inferencetest.Audio{
		Catalog: func(context.Context, inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
			switch mode.Load() {
			case 1:
				// Pre-dispatch local refusal (Status == 0, provablyNotPurchased) -> CostNone + key released.
				return nil, &inference.Error{Kind: inference.KindInvalidRequest, Detail: "bad prompt"}
			case 2:
				// Unsupported upstream format returned by provider -> rejected before streaming/ok settlement.
				return inferencetest.NewAudioStream("audio/ogg", "google/lyria-3-pro-preview", "gen-ogg", []byte("OggS\x00\x02"), inference.Usage{Cost: "0.08"}, nil), nil
			case 3:
				// SSE stream with n==0 audio bytes and reported zero cost, plus unsupported OGG in SSE.
				sse := `data: {"id":"gen-sse-ogg","choices":[{"index":0,"delta":{"audio":{"data":"` + oggChunk + `"}}}],"usage":{"cost":0}}` + "\n\ndata: [DONE]\n\n"
				return inference.NewLyriaSSEReader(io.NopCloser(strings.NewReader(sse)), "openrouter", "google/lyria-3-pro-preview")
			default:
				// Truncated Lyria SSE stream (connection dropped before [DONE]) -> settles partial, never ok.
				sse := `data: {"id":"gen-sse-trunc","choices":[{"index":0,"delta":{"audio":{"data":"` + mp3Chunk + `"}}}]}` + "\n\n"
				return inference.NewLyriaSSEReader(io.NopCloser(strings.NewReader(sse)), "openrouter", "google/lyria-3-pro-preview")
			}
		},
	}
	gw := newAudioTestGateway(t, fake, ledger)
	owner := inference.Owner{UserID: "user-f11"}
	req := inference.AudioRequest{Kind: inference.MediaKindMusic, Model: "openrouter:google/lyria-3-pro-preview", Prompt: "ambient"}

	// Case 1: Pre-dispatch uncharged refusal records CostNone and releases idempotency key.
	mode.Store(1)
	if _, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-f2-uncharged", req); inference.AsError(err).Kind != inference.KindInvalidRequest {
		t.Fatalf("case 1 err = %v", err)
	}
	// Key was released, so retrying same key reaches provider again (mode 2).
	mode.Store(2)
	if _, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-f2-uncharged", req); inference.AsError(err).Kind != inference.KindBadResponse {
		t.Fatalf("case 2 unsupported audio/ogg err = %v, want KindBadResponse", err)
	}
	// Unsupported format after provider ran keeps idempotency key as outcome_unknown.
	if _, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-f2-uncharged", req); inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown {
		t.Fatalf("case 2 retry err = %v, want KindIdempotencyOutcomeUnknown", err)
	}

	// Case 3: Unsupported OGG inside Lyria SSE preserves reported cost=0 and marks key unknown.
	mode.Store(3)
	if _, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-f11-sse-ogg", req); inference.AsError(err).Kind != inference.KindBadResponse {
		t.Fatalf("case 3 sse ogg err = %v, want KindBadResponse", err)
	}
	if _, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-f11-sse-ogg", req); inference.AsError(err).Kind != inference.KindIdempotencyOutcomeUnknown {
		t.Fatalf("case 3 retry err = %v, want KindIdempotencyOutcomeUnknown", err)
	}

	// Case 4: Truncated SSE song errors during Read and settles as partial, never ok.
	mode.Store(4)
	session, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-f11-trunc-1", req)
	if err != nil {
		t.Fatalf("start truncated sse: %v", err)
	}
	_, streamErr := io.CopyBuffer(io.Discard, session, make([]byte, 32*1024))
	if streamErr == nil {
		t.Fatal("expected error reading truncated SSE song")
	}
	session.Finish(streamErr)
	_ = session.Close()

	entries := ledger.Entries()
	if len(entries) != 4 {
		t.Fatalf("entries len = %d, want 4", len(entries))
	}
	if entries[0].Outcome.Status != inference.OutcomeError || entries[0].Outcome.Cost != inference.CostNone {
		t.Fatalf("entry[0] uncharged refusal = %+v, want error/CostNone", entries[0].Outcome)
	}
	if entries[1].Outcome.Status != inference.OutcomeError || entries[1].Outcome.Cost != inference.CostReported || entries[1].Outcome.Usage.Cost != "0.08" {
		t.Fatalf("entry[1] unsupported ogg = %+v, want error/CostReported 0.08", entries[1].Outcome)
	}
	if entries[2].Outcome.Status != inference.OutcomeError || entries[2].Outcome.Cost != inference.CostReported || entries[2].Outcome.Usage.Cost != "0" {
		t.Fatalf("entry[2] sse ogg zero cost = %+v, want error/CostReported 0", entries[2].Outcome)
	}
	if entries[3].Outcome.Status != inference.OutcomePartial {
		t.Fatalf("entry[3] truncated sse = %+v, want OutcomePartial", entries[3].Outcome)
	}
}

func TestAudioIdempotencyLeaseExceedsAudioCallBudget(t *testing.T) {
	if inference.IdempotencyLease <= inference.AudioCallBudget {
		t.Fatalf("IdempotencyLease (%v) must exceed AudioCallBudget (%v)", inference.IdempotencyLease, inference.AudioCallBudget)
	}
	var mu sync.Mutex
	now := time.Now()
	store := &inferencetest.IdempotencyStore{Now: func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}}
	owner := inference.Owner{UserID: "user-lease"}
	claim, err := store.Claim(context.Background(), owner, "audio:lease-test-key", "digest-1")
	if err != nil || claim.State != inference.ClaimAcquired {
		t.Fatalf("initial claim = %+v, %v", claim, err)
	}
	// Advance clock to 205s (near the end of the 210s AudioCallBudget, past the old 180s lease).
	mu.Lock()
	now = now.Add(205 * time.Second)
	mu.Unlock()
	retry, err := store.Claim(context.Background(), owner, "audio:lease-test-key", "digest-1")
	if err != nil || retry.State != inference.ClaimInProgress {
		t.Fatalf("retry at 205s = %+v %v, want ClaimInProgress", retry, err)
	}
}
