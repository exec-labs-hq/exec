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
	"strings"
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
	openAITimeout = 12 * time.Second
)

// Provider names accepted in Handler.Provider. The empty value means OpenAI (legacy behavior).
const (
	ProviderOpenAI = "openai"
	ProviderGemini = "gemini"
)

// Voices are the Gemini Live prebuilt voices. The first, Puck, is the default.
var Voices = []string{"Puck", "Achird", "Zephyr", "Aoede", "Kore", "Fenrir", "Leda", "Charon", "Sulafat", "Vindemiatrix"}

// OpenAIVoices are the names the legacy OpenAI speech provider accepts.
var OpenAIVoices = []string{"marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"}

// Handler serves POST /v1/voice/preview.
//
// Provider is "gemini" or "openai"; empty means "openai". For Gemini, APIKey is the Google key,
// Model is the Live model (for example "gemini-3.8-live", with or without a "models/" prefix) and
// UpstreamURL optionally overrides the websocket endpoint (test hook). For OpenAI, URL and HTTP
// keep their old meaning.
type Handler struct {
	Provider string
	APIKey   string
	Model    string
	// AllowedVoices is the live-call policy; empty means the full catalog. A voice a call would
	// refuse is refused here too, so a sample never promises a voice that then fails.
	AllowedVoices []string
	UpstreamURL   string
	URL           string
	HTTP          *http.Client

	mu    sync.Mutex
	cache map[string]clip
	// slots bounds simultaneous Gemini sessions across voices.
	slots     chan struct{}
	slotsOnce sync.Once
	// flights makes concurrent first requests for one voice share a single synthesis. At most one
	// entry exists per voice, and waiters block on a channel, so nothing grows with request volume.
	flights map[string]*flight
}

type clip struct {
	mime string
	data []byte
}

type flight struct {
	done chan struct{}
	c    clip
	err  error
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

func (h *Handler) gemini() bool { return strings.EqualFold(h.Provider, ProviderGemini) }

func (h *Handler) allowed(voice string) bool {
	list := OpenAIVoices
	if h.gemini() {
		list = Voices
		if len(h.AllowedVoices) > 0 {
			list = h.AllowedVoices
		}
	}
	for _, candidate := range list {
		if candidate == voice {
			return true
		}
	}
	return false
}

// Preview returns a short spoken sample of one voice as base64 audio (WAV for Gemini, MP3 for OpenAI).
func (h *Handler) Preview(w http.ResponseWriter, r *http.Request) {
	if _, ok := authmw.ClerkUserID(r); !ok {
		fail(w, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	var in request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10)).Decode(&in); err != nil || !h.allowed(in.Voice) {
		fail(w, http.StatusBadRequest, "invalid_request", "That voice is not available.")
		return
	}
	c, err := h.audio(r.Context(), in.Voice)
	if err != nil {
		fail(w, http.StatusBadGateway, "voice_preview_unavailable", "Couldn't play that voice right now.")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_ = json.NewEncoder(w).Encode(response{MIME: c.mime, Audio: base64.StdEncoding.EncodeToString(c.data)})
}

func (h *Handler) cached(voice string) []byte {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.cache[voice].data
}

// audio returns the cached sample, or joins or starts the one synthesis for this voice. The request
// deadline starts here, before any wait, and every wait also ends when the caller's context does.
func (h *Handler) audio(ctx context.Context, voice string) (clip, error) {
	timeout := openAITimeout
	if h.gemini() {
		timeout = geminiTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	for {
		h.mu.Lock()
		if c, ok := h.cache[voice]; ok {
			h.mu.Unlock()
			return c, nil
		}
		f, joining := h.flights[voice]
		if !joining {
			if h.flights == nil {
				h.flights = map[string]*flight{}
			}
			f = &flight{done: make(chan struct{})}
			h.flights[voice] = f
		}
		h.mu.Unlock()
		if !joining {
			return h.lead(ctx, voice, f)
		}
		select {
		case <-f.done:
		case <-ctx.Done():
			return clip{}, ctx.Err()
		}
		// A leader that was cancelled says nothing about the provider, so try again.
		if f.err == nil || !errors.Is(f.err, context.Canceled) {
			return f.c, f.err
		}
	}
}

func (h *Handler) lead(ctx context.Context, voice string, f *flight) (clip, error) {
	if h.gemini() {
		f.c, f.err = h.geminiClip(ctx, voice)
	} else {
		f.c, f.err = h.openAIClip(ctx, voice)
	}
	h.mu.Lock()
	if f.err == nil {
		if h.cache == nil {
			h.cache = map[string]clip{}
		}
		h.cache[voice] = f.c
	}
	delete(h.flights, voice)
	h.mu.Unlock()
	close(f.done)
	return f.c, f.err
}

func (h *Handler) openAIClip(ctx context.Context, voice string) (clip, error) {
	body, _ := json.Marshal(map[string]any{
		"model": model, "voice": voice, "input": sample, "instructions": style, "response_format": "mp3",
	})
	url := h.URL
	if url == "" {
		url = defaultURL
	}
	upstream, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return clip{}, err
	}
	upstream.Header.Set("Authorization", "Bearer "+h.APIKey)
	upstream.Header.Set("Content-Type", "application/json")
	client := h.HTTP
	if client == nil {
		client = http.DefaultClient
	}
	res, err := client.Do(upstream)
	if err != nil {
		return clip{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return clip{}, errors.New("speech synthesis failed")
	}
	// Read one byte past the limit so an oversized sample fails instead of playing cut short.
	data, err := io.ReadAll(io.LimitReader(res.Body, maxAudioBytes+1))
	if err != nil || len(data) == 0 || len(data) > maxAudioBytes {
		return clip{}, errors.New("unusable speech")
	}
	return clip{mime: "audio/mpeg", data: data}, nil
}
