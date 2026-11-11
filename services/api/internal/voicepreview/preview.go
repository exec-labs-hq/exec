// Package voicepreview lets a signed-in person hear a spoken voice before choosing it.
//
// Why: the Settings voice picker plays a short sample of each voice. The provider key stays on
// the server, the sample is fixed text, and each voice is synthesized once and then served from
// memory, so the endpoint cannot be used to spend the key on arbitrary text or at volume.
package voicepreview

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"sync"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
)

const (
	defaultURL = "https://api.openai.com/v1/audio/speech"
	model      = "gpt-4o-mini-tts"
	sample     = "Hello. I am Baymax, your personal companion. I am here to help. How are you feeling today?"
	style      = "Voice of a gentle, caring healthcare companion robot. Soft-spoken, slow and unhurried, " +
		"with a mild, even, almost monotone warmth and simple, sincere, slightly naive phrasing. Never dramatic or excited."
	maxAudioBytes = 1 << 20
)

// Voices are the names the provider accepts for a spoken voice.
var Voices = []string{"marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"}

// Handler serves POST /v1/voice/preview.
type Handler struct {
	APIKey string
	URL    string
	HTTP   *http.Client

	mu    sync.Mutex
	cache map[string][]byte
	// locks makes concurrent first requests for one voice share a single synthesis.
	locks map[string]*sync.Mutex
}

type request struct {
	Voice string `json:"voice"`
}

type response struct {
	MIME  string `json:"mime"`
	Audio string `json:"audio"`
}

func fail(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{
		"code": code, "message": message, "retryable": status >= 500,
	}})
}

func allowed(voice string) bool {
	for _, candidate := range Voices {
		if candidate == voice {
			return true
		}
	}
	return false
}

// Preview returns a short spoken sample of one voice as base64 MP3.
func (h *Handler) Preview(w http.ResponseWriter, r *http.Request) {
	if _, ok := authmw.ClerkUserID(r); !ok {
		fail(w, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var in request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil || !allowed(in.Voice) {
		fail(w, http.StatusBadRequest, "invalid_request", "That voice is not available.")
		return
	}
	audio, err := h.audio(r.Context(), in.Voice)
	if err != nil {
		fail(w, http.StatusBadGateway, "voice_preview_unavailable", "Couldn't play that voice right now.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_ = json.NewEncoder(w).Encode(response{MIME: "audio/mpeg", Audio: base64.StdEncoding.EncodeToString(audio)})
}

func (h *Handler) cached(voice string) []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cache[voice]
}

func (h *Handler) voiceLock(voice string) *sync.Mutex {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.locks == nil {
		h.locks = map[string]*sync.Mutex{}
	}
	if h.locks[voice] == nil {
		h.locks[voice] = &sync.Mutex{}
	}
	return h.locks[voice]
}

func (h *Handler) audio(ctx context.Context, voice string) ([]byte, error) {
	if cached := h.cached(voice); cached != nil {
		return cached, nil
	}
	lock := h.voiceLock(voice)
	lock.Lock()
	defer lock.Unlock()
	// Another request may have finished the synthesis while this one waited.
	if cached := h.cached(voice); cached != nil {
		return cached, nil
	}
	body, _ := json.Marshal(map[string]any{
		"model": model, "voice": voice, "input": sample, "instructions": style, "response_format": "mp3",
	})
	url := h.URL
	if url == "" {
		url = defaultURL
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	upstream, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	upstream.Header.Set("Authorization", "Bearer "+h.APIKey)
	upstream.Header.Set("Content-Type", "application/json")
	client := h.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(upstream)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, errors.New("speech synthesis failed")
	}
	// Read one byte past the limit so an oversized sample fails instead of playing cut short.
	data, err := io.ReadAll(io.LimitReader(res.Body, maxAudioBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxAudioBytes {
		return nil, errors.New("unusable speech")
	}
	h.mu.Lock()
	if h.cache == nil {
		h.cache = map[string][]byte{}
	}
	h.cache[voice] = data
	h.mu.Unlock()
	return data, nil
}
