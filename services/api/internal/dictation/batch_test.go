package dictation

import (
	"bytes"
	"context"
	"encoding/base64"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
)

func TestBatchTakeUploadsOnlyOnReleaseAndKeepsSamplesAndLanguage(t *testing.T) {
	call := make(chan []byte, 1)
	r := newRig(t, func(cfg *Config) {
		cfg.APIKey, cfg.Recorder = "", nil
		cfg.TranscribePCM = func(_ context.Context, userID string, pcm []byte, language string, deliver func(string, error)) {
			if userID != "user-1" || language != "pt-BR" {
				t.Errorf("unexpected owner or language: %s %s", userID, language)
			}
			call <- pcm
			deliver("  texto falado.\n", nil)
		}
	}, "pt-BR")
	r.send(map[string]any{"type": frameTakeStart, "take": "first"})
	r.send(map[string]any{"type": frameTakeAudio, "data": base64.StdEncoding.EncodeToString([]byte{1, 2, 3, 4})})
	r.send(map[string]any{"type": frameTakeAudio, "data": base64.StdEncoding.EncodeToString([]byte{5, 6})})

	// A refused empty ID leaves the take intact and acknowledges the preceding frames.
	r.send(map[string]any{"type": frameTakeStart})
	if got := r.read(); got.Code != codeProtocol {
		t.Fatalf("expected protocol frame, got %+v", got)
	}
	select {
	case <-call:
		t.Fatal("audio was uploaded before the key was released")
	default:
	}

	r.send(map[string]any{"type": frameTakeEnd})
	if got := r.read(); got.Type != frameFinal || got.Take != "first" || got.Text != "texto falado." {
		t.Fatalf("unexpected final frame: %+v", got)
	}
	select {
	case pcm := <-call:
		if !bytes.Equal(pcm, []byte{1, 2, 3, 4, 5, 6}) {
			t.Fatal("PCM was not preserved across chunks")
		}
	default:
		t.Fatal("final arrived without a provider request")
	}
	if conns, _ := r.google.snapshot(); conns != 0 {
		t.Fatal("batch dictation must not dial Google Live")
	}
	if !r.metric(`exec_api_oss_openrouter_dictation_finalize_seconds_count{outcome="ok"} 1`) {
		t.Fatal("batch finalize latency was not recorded")
	}
}

func TestBatchCancelsRequestAndDropsLateResult(t *testing.T) {
	started, revoked := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	r := newRig(t, func(cfg *Config) {
		cfg.APIKey, cfg.Recorder = "", nil
		cfg.TranscribePCM = func(ctx context.Context, _ string, _ []byte, _ string, deliver func(string, error)) {
			if calls.Add(1) == 1 {
				close(started)
				<-ctx.Done()
				close(revoked)
				deliver("stale text", nil)
				return
			}
			deliver("current text", nil)
		}
	}, "")
	r.send(map[string]any{"type": frameTakeStart, "take": "abandoned"})
	r.audio(480)
	r.send(map[string]any{"type": frameTakeEnd})
	awaitBatchSignal(t, started)
	r.send(map[string]any{"type": frameTakeCancel})
	awaitBatchSignal(t, revoked)

	if got := r.speak("current"); got.Take != "current" || got.Text != "current text" {
		t.Fatalf("canceled attempt leaked into the new take: %+v", got)
	}
	if !r.metric(`exec_api_oss_openrouter_dictation_finalize_seconds_count{outcome="cancelled"} 1`) {
		t.Fatal("canceled batch finalize latency was not recorded")
	}
}

func TestBatchQuietAndOversizedTakesDoNotCallProvider(t *testing.T) {
	var calls atomic.Int32
	r := newRig(t, func(cfg *Config) {
		cfg.APIKey, cfg.Recorder = "", nil
		cfg.MaxTake = time.Second
		cfg.TranscribePCM = func(context.Context, string, []byte, string, func(string, error)) {
			calls.Add(1)
		}
	}, "")
	r.send(map[string]any{"type": frameTakeStart, "take": "too-long"})
	r.audio(bytesPerSecond)
	r.audio(2)
	r.send(map[string]any{"type": frameTakeEnd})
	if got := r.read(); got.Take != "too-long" || got.Code != codeTooLong {
		t.Fatalf("oversized take was not rejected: %+v", got)
	}

	r.send(map[string]any{"type": frameTakeStart, "take": "no-audio"})
	r.send(map[string]any{"type": frameTakeEnd})
	if got := r.read(); got.Take != "no-audio" || got.Type != frameFinal || got.Text != "" {
		t.Fatalf("a take with no audio must finalize empty: %+v", got)
	}
	if calls.Load() != 0 {
		t.Fatal("a refused or empty take reached the provider")
	}
}

func TestBatchDeadlineCancelsTheProviderRequest(t *testing.T) {
	cancelled := make(chan struct{})
	r := newRig(t, func(cfg *Config) {
		cfg.APIKey, cfg.Recorder = "", nil
		cfg.FinalTimeout = 100 * time.Millisecond
		cfg.TranscribePCM = func(ctx context.Context, _ string, _ []byte, _ string, deliver func(string, error)) {
			<-ctx.Done()
			close(cancelled)
			deliver("", ctx.Err())
		}
	}, "")
	if got := r.speak("slow"); got.Take != "slow" || got.Code != codeTimeout {
		t.Fatalf("expected timeout, got %+v", got)
	}
	awaitBatchSignal(t, cancelled)
	if !r.metric(`exec_api_oss_openrouter_dictation_finalize_seconds_count{outcome="timeout"} 1`) {
		t.Fatal("timed-out batch finalize latency was not recorded")
	}
}

func awaitBatchSignal(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for batch transcription")
	}
}

func TestBatchTimeoutGrowsWithSpeechAndStaysBelowTheDesktopBackstop(t *testing.T) {
	s := &session{cfg: Config{FinalTimeout: 8 * time.Second}}
	if got := s.batchTimeout(0); got != 8*time.Second {
		t.Fatalf("empty take keeps the base limit, got %s", got)
	}
	// 100 seconds of speech earns 50 more seconds.
	if got := s.batchTimeout(100 * bytesPerSecond); got != 58*time.Second {
		t.Fatalf("long take limit = %s, want 58s", got)
	}
}

func TestBatchReportsOnlyRefusedKeysAsKeyRejected(t *testing.T) {
	for _, tc := range []struct {
		kind inference.Kind
		code string
	}{
		{inference.KindProviderCredentials, codeKeyRejected},
		{inference.KindOutOfCredits, codeKeyRejected},
		{inference.KindUpstreamFailure, codeUpstream},
		{inference.KindRateLimited, codeUpstream},
	} {
		r := newRig(t, func(cfg *Config) {
			cfg.APIKey, cfg.Recorder = "", nil
			cfg.TranscribePCM = func(_ context.Context, _ string, _ []byte, _ string, deliver func(string, error)) {
				deliver("", &inference.Error{Provider: "openrouter", Kind: tc.kind})
			}
		}, "")
		if got := r.speak("take"); got.Code != tc.code {
			t.Errorf("%s: code = %q, want %q", tc.kind, got.Code, tc.code)
		}
	}
}
