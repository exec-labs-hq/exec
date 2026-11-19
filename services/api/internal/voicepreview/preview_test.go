package voicepreview

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
)

func call(h *Handler, body string, signedIn bool) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/v1/voice/preview", strings.NewReader(body))
	if signedIn {
		req = req.WithContext(authmw.WithClerkUserID(context.Background(), "user_1"))
	}
	rec := httptest.NewRecorder()
	h.Preview(rec, req)
	return rec
}

func TestPreviewSynthesizesOncePerVoiceAndNeverForArbitraryInput(t *testing.T) {
	var hits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		if text, ok := in["input"].(string); !ok || !strings.Contains(text, "Exec") || strings.Contains(text, "Baymax") || strings.Contains(text, "personal companion") {
			t.Errorf("preview must describe the shared Voice capability: %v", in["input"])
		}
		if in["voice"] != "ash" || in["input"] != sample || r.Header.Get("Authorization") != "Bearer sk-x" {
			t.Errorf("unexpected upstream request: %v", in)
		}
		_, _ = w.Write([]byte("mp3-bytes"))
	}))
	defer upstream.Close()
	h := &Handler{APIKey: "sk-x", URL: upstream.URL}

	for i := 0; i < 2; i++ {
		rec := call(h, `{"voice":"ash"}`, true)
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"audio/mpeg"`) {
			t.Fatalf("status %d body %s", rec.Code, rec.Body.String())
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("expected one synthesis, got %d", hits.Load())
	}
	if rec := call(h, `{"voice":"not-a-voice"}`, true); rec.Code != 400 {
		t.Fatalf("unknown voice: %d", rec.Code)
	}
	if rec := call(h, `{"voice":"ash"}`, false); rec.Code != 401 {
		t.Fatalf("signed out: %d", rec.Code)
	}
}

func TestConcurrentFirstRequestsShareOneSynthesis(t *testing.T) {
	var hits atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		time.Sleep(50 * time.Millisecond)
		_, _ = w.Write([]byte("mp3-bytes"))
	}))
	defer upstream.Close()
	h := &Handler{APIKey: "sk-x", URL: upstream.URL}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if rec := call(h, `{"voice":"ash"}`, true); rec.Code != 200 {
				t.Errorf("status %d", rec.Code)
			}
		}()
	}
	wg.Wait()
	if hits.Load() != 1 {
		t.Fatalf("expected one synthesis, got %d", hits.Load())
	}
}

func TestOversizedSpeechIsAnErrorNotATruncatedSample(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(make([]byte, maxAudioBytes+10))
	}))
	defer upstream.Close()
	h := &Handler{APIKey: "sk-x", URL: upstream.URL}
	if rec := call(h, `{"voice":"ash"}`, true); rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", rec.Code)
	}
	if h.cached("ash") != nil {
		t.Fatal("an oversized sample must not be cached")
	}
}
