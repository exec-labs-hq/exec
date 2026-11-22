package voicepreview

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
)

type fakeSynthesizer struct {
	hits  atomic.Int32
	delay time.Duration
	mime  string
	data  []byte
	err   error
	seen  []string
	mu    sync.Mutex
}

func (f *fakeSynthesizer) Synthesize(ctx context.Context, voice string) (string, []byte, error) {
	f.hits.Add(1)
	f.mu.Lock()
	f.seen = append(f.seen, voice)
	f.mu.Unlock()
	if f.delay > 0 {
		select {
		case <-time.After(f.delay):
		case <-ctx.Done():
			return "", nil, ctx.Err()
		}
	}
	if f.err != nil {
		return "", nil, f.err
	}
	mime := f.mime
	if mime == "" {
		mime = "audio/wav"
	}
	return mime, f.data, nil
}

func call(h *Handler, body string, signedIn bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/v1/voice/preview", strings.NewReader(body))
	if signedIn {
		req = req.WithContext(authmw.WithClerkUserID(context.Background(), "user_1"))
	}
	rec := httptest.NewRecorder()
	h.Preview(rec, req)
	return rec
}

func TestPreviewSynthesizesOncePerGeminiVoiceAndRejectsLegacyVoices(t *testing.T) {
	if !strings.Contains(sample, "Exec") || strings.Contains(sample, "Baymax") || strings.Contains(sample, "personal companion") {
		t.Fatalf("preview sample must describe the shared Exec voice capability: %q", sample)
	}
	synth := &fakeSynthesizer{data: []byte("wav-bytes")}
	h := &Handler{Provider: ProviderGemini, Synthesizer: synth}

	for range 2 {
		rec := call(h, `{"voice":"Puck"}`, true)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"audio/wav"`) {
			t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
		}
	}
	if synth.hits.Load() != 1 {
		t.Fatalf("expected one synthesis, got %d", synth.hits.Load())
	}
	for _, rejected := range []string{"ash", "cedar", "marin", "not-a-voice"} {
		if rec := call(h, `{"voice":"`+rejected+`"}`, true); rec.Code != http.StatusBadRequest {
			t.Fatalf("voice %q should be rejected: %d", rejected, rec.Code)
		}
	}
	if rec := call(h, `{"voice":"Puck"}`, false); rec.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", rec.Code)
	}
	if rec := call(&Handler{Provider: "openai", Synthesizer: synth}, `{"voice":"Puck"}`, true); rec.Code != http.StatusBadRequest {
		t.Fatalf("non-Gemini provider must be rejected: %d", rec.Code)
	}
}

func TestConcurrentFirstRequestsShareOneSynthesis(t *testing.T) {
	synth := &fakeSynthesizer{delay: 40 * time.Millisecond, data: []byte("wav-bytes")}
	h := &Handler{Synthesizer: synth}
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if rec := call(h, `{"voice":"Puck"}`, true); rec.Code != http.StatusOK {
				t.Errorf("status %d", rec.Code)
			}
		}()
	}
	wg.Wait()
	if synth.hits.Load() != 1 {
		t.Fatalf("expected one synthesis, got %d", synth.hits.Load())
	}
}

func TestOversizedSpeechIsAnErrorNotATruncatedSample(t *testing.T) {
	synth := &fakeSynthesizer{data: make([]byte, maxAudioBytes+10)}
	h := &Handler{Synthesizer: synth}
	if rec := call(h, `{"voice":"Puck"}`, true); rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", rec.Code)
	}
	if h.cached("Puck") != nil {
		t.Fatal("an oversized sample must not be cached")
	}
}
