package media

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

const faultBody = `{"kind":"music","model":"openrouter:google/lyria-3-pro-preview","prompt":"fault test"}`

func faultCatalog(context.Context, inference.MediaKind) ([]inference.MediaModel, error) {
	return []inference.MediaModel{inferencetest.MusicModel()}, nil
}

func postAudio(t *testing.T, url, key string) *http.Response {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url+"/v1/media/audio", strings.NewReader(faultBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func waitSettled(t *testing.T, ledger *inferencetest.Ledger) inferencetest.Entry {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if entries := ledger.Entries(); len(entries) == 1 && entries[0].Settled {
			return entries[0]
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("ledger never settled: %+v", ledger.Entries())
	return inferencetest.Entry{}
}

// Fault row: gateway 5xx or timeout on audio submit. It fails once, the provider is called exactly once
// (no silent retry inside the request) and the ledger settles as an error, never as a purchase.
func TestAudioSubmitUpstreamFailureFailsOnceWithoutSilentRetry(t *testing.T) {
	for _, kind := range []inference.Kind{inference.KindUpstreamFailure, inference.KindUpstreamBusy, inference.KindTimeout} {
		var calls atomic.Int32
		ledger := &inferencetest.Ledger{}
		fake := &inferencetest.Audio{
			Catalog: faultCatalog,
			Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
				calls.Add(1)
				return nil, &inference.Error{Kind: kind}
			},
		}
		server := newAudioMediaTestServer(t, fake, ledger)
		resp := postAudio(t, server.URL, "audio-fault-submit-"+string(kind))
		resp.Body.Close()
		if resp.StatusCode < 500 && resp.StatusCode != http.StatusTooManyRequests {
			t.Fatalf("%s: status %d, want a failure", kind, resp.StatusCode)
		}
		if got := calls.Load(); got != 1 {
			t.Fatalf("%s: provider called %d times, want exactly 1", kind, got)
		}
		if entry := waitSettled(t, ledger); entry.Outcome.Status != inference.OutcomeError {
			t.Fatalf("%s: outcome %q, want error", kind, entry.Outcome.Status)
		}
	}
}

// Fault row: gateway aborts audio mid-stream. The client sees a failed stream, never a clean EOF that could
// be installed as a finished blob, and the ledger settles as partial.
func TestAudioMidStreamUpstreamAbortIsNeverACleanEOF(t *testing.T) {
	var logBuf lockedBuffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	ledger := &inferencetest.Ledger{}
	payload := append([]byte("ID3\x03\x00\x00\x00\x00\x00\x00"), bytes.Repeat([]byte{7}, 4096)...)
	fake := &inferencetest.Audio{
		Catalog: faultCatalog,
		Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
			return inferencetest.NewAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-abort", payload, inference.Usage{}, errors.New("upstream reset")), nil
		},
	}
	server := newAudioMediaTestServer(t, fake, ledger)
	resp := postAudio(t, server.URL, "audio-fault-abort-0001")
	defer resp.Body.Close()
	if _, err := io.ReadAll(resp.Body); err == nil {
		t.Fatal("a mid-stream upstream failure must surface as a read error, not a clean EOF")
	}
	if entry := waitSettled(t, ledger); entry.Outcome.Status == inference.OutcomeOK {
		t.Fatalf("outcome %q must not be ok after an abort", entry.Outcome.Status)
	}
	if !strings.Contains(logBuf.String(), "media audio stream copy failed") || !strings.Contains(logBuf.String(), "media_stream_interrupted") {
		t.Fatalf("expected mid-stream copy failure log, got: %s", logBuf.String())
	}
}

// lockedBuffer is a bytes.Buffer safe for a handler goroutine to log into while the test reads it.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func (b *lockedBuffer) Reset() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.buf.Reset()
}
