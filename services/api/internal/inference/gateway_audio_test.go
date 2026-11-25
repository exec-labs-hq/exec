package inference_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func newAudioTestGateway(t *testing.T, audio *inferencetest.Audio, ledger *inferencetest.Ledger) *inference.Gateway {
	t.Helper()
	reg, err := inference.NewRegistry(inference.Provider{
		Name: "openrouter", Audio: audio, Transcribe: audio, MediaCatalog: audio,
	})
	if err != nil {
		t.Fatal(err)
	}
	gw, err := inference.NewGateway(inference.GatewayConfig{
		Registry:    reg,
		Policy:      inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*", "openrouter:openai/*", "openrouter:elevenlabs/*"}},
		Ledger:      ledger,
		Idempotency: &inferencetest.IdempotencyStore{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gw.Stop)
	return gw
}

func TestGatewayAudioReplayReturnsAlreadySettledAndUnknownPriceRefuses(t *testing.T) {
	var calls atomic.Int32
	ledger := &inferencetest.Ledger{}
	unpriced := inferencetest.MusicModel()
	unpriced.Ref = "google/lyria-3-unpriced-preview"
	unpriced.Price.Estimate = "unavailable"
	unpriced.Price.RateUSD = ""

	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			if kind == inference.MediaKindMusic {
				return []inference.MediaModel{inferencetest.MusicModel(), unpriced}, nil
			}
			return nil, nil
		},
		Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
			calls.Add(1)
			return inferencetest.NewAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-1", []byte("ID3\x03\x00\x00\x00\x00\x00\x00audio"), inference.Usage{Cost: "0.08"}, nil), nil
		},
	}
	gw := newAudioTestGateway(t, fake, ledger)
	owner := inference.Owner{UserID: "user-1"}

	// Unknown price refuses admission before calling upstream.
	if _, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-unpriced-123", inference.AudioRequest{
		Kind: inference.MediaKindMusic, Model: "openrouter:google/lyria-3-unpriced-preview", Prompt: "ambient pad",
	}); inference.AsError(err).Kind != inference.KindModelUnavailable {
		t.Fatalf("expected KindModelUnavailable for unknown price, got %v", err)
	}
	if calls.Load() != 0 || len(ledger.Entries()) != 0 {
		t.Fatalf("unknown price triggered call=%d ledger=%d", calls.Load(), len(ledger.Entries()))
	}

	// First paid stream succeeds and settles ledger.
	req := inference.AudioRequest{Kind: inference.MediaKindMusic, Model: "openrouter:google/lyria-3-pro-preview", Prompt: "ambient pad"}
	session, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-success-123", req)
	if err != nil {
		t.Fatalf("start audio: %v", err)
	}
	var out bytes.Buffer
	if _, err := io.CopyBuffer(&out, session, make([]byte, 32*1024)); err != nil {
		t.Fatalf("stream copy: %v", err)
	}
	session.Finish(nil)
	_ = session.Close()

	entries := ledger.Entries()
	if len(entries) != 1 || !entries[0].Settled || entries[0].Outcome.Status != inference.OutcomeOK || entries[0].Outcome.Usage.Cost != "0.08" {
		t.Fatalf("ledger = %+v", entries)
	}
	if entries[0].Operation != inference.OperationMusic || entries[0].EstimatedCostUSD != "0.08" {
		t.Fatalf("entry op/estimate = %+v", entries[0])
	}

	// Replay returns KindAlreadySettled with generation ID and never calls provider again.
	_, err = gw.StartAudioOnce(context.Background(), owner, "audio-key-success-123", req)
	typed := inference.AsError(err)
	if typed.Kind != inference.KindAlreadySettled || typed.GenerationID != session.ID() {
		t.Fatalf("replay err = %+v, want KindAlreadySettled id=%q", typed, session.ID())
	}
	if calls.Load() != 1 {
		t.Fatalf("provider called %d times on replay", calls.Load())
	}
}

func TestGatewayAudioMidStreamAbortMarksPartialAndDisconnectCancelsUpstream(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	canceled := make(chan struct{}, 1)
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		Generate: func(ctx context.Context, req inference.AudioRequest) (inference.AudioStream, error) {
			if req.Prompt == "abort" {
				return inferencetest.NewAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-abort", []byte("ID3\x03\x00\x00"), inference.Usage{}, errors.New("upstream reset")), nil
			}
			pr, pw := io.Pipe()
			go func() {
				_, _ = pw.Write([]byte("ID3\x03\x00\x00"))
				<-ctx.Done()
				canceled <- struct{}{}
				_ = pw.CloseWithError(ctx.Err())
			}()
			return inferencetest.NewReaderAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-cancel", pr), nil
		},
	}
	gw := newAudioTestGateway(t, fake, ledger)
	owner := inference.Owner{UserID: "user-2"}

	// Case 1: Mid-stream abort marks ledger partial with unknown cost.
	s1, err := gw.StartAudioOnce(context.Background(), owner, "audio-key-abort-1234", inference.AudioRequest{
		Kind: inference.MediaKindMusic, Model: "openrouter:google/lyria-3-pro-preview", Prompt: "abort",
	})
	if err != nil {
		t.Fatalf("start abort: %v", err)
	}
	_, readErr := io.CopyBuffer(io.Discard, s1, make([]byte, 32*1024))
	if readErr == nil {
		t.Fatal("expected mid-stream error")
	}
	s1.Finish(readErr)
	_ = s1.Close()

	// Case 2: Client disconnect cancels upstream context and settles ledger.
	reqCtx, cancelReq := context.WithCancel(context.Background())
	s2, err := gw.StartAudioOnce(reqCtx, owner, "audio-key-cancel-123", inference.AudioRequest{
		Kind: inference.MediaKindMusic, Model: "openrouter:google/lyria-3-pro-preview", Prompt: "hold",
	})
	if err != nil {
		t.Fatalf("start cancel: %v", err)
	}
	buf := make([]byte, 16)
	if _, err := s2.Read(buf); err != nil {
		t.Fatalf("first chunk read: %v", err)
	}
	cancelReq()
	<-canceled
	s2.Finish(reqCtx.Err())
	_ = s2.Close()

	entries := ledger.Entries()
	if len(entries) != 2 {
		t.Fatalf("entries = %d, want 2", len(entries))
	}
	if !entries[0].Settled || entries[0].Outcome.Status != inference.OutcomePartial || entries[0].Outcome.Cost != inference.CostUnknown {
		t.Fatalf("abort ledger = %+v", entries[0])
	}
	if !entries[1].Settled || entries[1].Outcome.Status != inference.OutcomePartial || entries[1].Outcome.Cost != inference.CostUnknown {
		t.Fatalf("disconnect ledger = %+v", entries[1])
	}
}

func TestGatewayTranscribeOnceHappyPathAndReplay(t *testing.T) {
	var calls atomic.Int32
	ledger := &inferencetest.Ledger{}
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			if kind == inference.MediaKindTranscribe {
				return []inference.MediaModel{inferencetest.TranscribeModel()}, nil
			}
			return nil, nil
		},
		TranscribeFunc: func(context.Context, inference.TranscribeRequest) (inference.TranscribeResult, error) {
			calls.Add(1)
			u := inference.Usage{Cost: "0.00015"}
			u.Add(inference.MeterAudioSeconds, inference.UnitSeconds, 20, "")
			return inference.TranscribeResult{
				ProviderRequestID: "stt-1",
				Model:             "openai/whisper-large-v3",
				Language:          "en",
				DurationS:         19.4,
				Words:             []inference.TranscribeWord{{StartMS: 100, EndMS: 450, Text: "hello"}},
				Usage:             u,
			}, nil
		},
	}
	gw := newAudioTestGateway(t, fake, ledger)
	owner := inference.Owner{UserID: "user-3"}
	req := inference.TranscribeRequest{Model: "openrouter:openai/whisper-large-v3", Format: "wav", Audio: inferencetest.SilentWAV(2)}

	resp, replayed, err := gw.TranscribeOnce(context.Background(), owner, "transcribe-key-12345", req)
	if err != nil || replayed || resp.Language != "en" || len(resp.Words) != 1 || resp.Words[0].StartMS != 100 {
		t.Fatalf("first transcribe: resp=%+v replayed=%v err=%v", resp, replayed, err)
	}
	resp2, replayed2, err := gw.TranscribeOnce(context.Background(), owner, "transcribe-key-12345", req)
	if err != nil || !replayed2 || len(resp2.Words) != 1 || calls.Load() != 1 {
		t.Fatalf("replay transcribe: resp=%+v replayed=%v calls=%d err=%v", resp2, replayed2, calls.Load(), err)
	}
	entries := ledger.Entries()
	if len(entries) != 1 || entries[0].Operation != inference.OperationTranscribe || entries[0].Outcome.Usage.Quantity(inference.MeterAudioSeconds) != 20 {
		t.Fatalf("transcribe ledger = %+v", entries)
	}
}
