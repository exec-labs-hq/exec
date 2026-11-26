// Package voicepreview lets a signed-in person hear a spoken voice before choosing it.
//
// Why: the Settings voice picker plays a short sample of each voice. Synthesis runs behind a
// provider Synthesizer adapter backed solely by Gemini 3.8 Live, the sample is fixed text, and
// each voice is synthesized once and served from memory, so the endpoint cannot be used to spend
// the server key on arbitrary text or at volume.
package voicepreview

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/logging"
)

const (
	sample        = "Hello. This is a voice preview for Exec. Use this sound across your bots and projects."
	maxAudioBytes = 1 << 20
)

// ProviderGemini is the voice preview provider served by Handler.
const ProviderGemini = "gemini"

// Voices are the Gemini Live prebuilt voices. The first, Puck, is the default.
var Voices = []string{"Puck", "Achird", "Zephyr", "Aoede", "Kore", "Fenrir", "Leda", "Charon", "Sulafat", "Vindemiatrix"}

// Synthesizer produces one bounded audio sample for a catalog voice.
type Synthesizer interface {
	Synthesize(ctx context.Context, voice string) (mime string, data []byte, err error)
}

// Handler serves POST /v1/voice/preview.
//
// Provider must be empty or ProviderGemini. APIKey is the Google key, Model is the Live model
// ("gemini-3.8-live", with or without a "models/" prefix), and UpstreamURL optionally overrides
// the websocket endpoint in tests. Synthesizer may also be injected directly in tests.
type Handler struct {
	Provider string
	APIKey   string
	Model    string
	// AllowedVoices is the live-call policy; empty means the full catalog. A voice a call would
	// refuse is refused here too, so a sample never promises a voice that then fails.
	AllowedVoices []string
	UpstreamURL   string
	HTTP          *http.Client
	Synthesizer   Synthesizer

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

func (h *Handler) validProvider() bool {
	return h.Provider == "" || strings.EqualFold(h.Provider, ProviderGemini)
}

func (h *Handler) allowed(voice string) bool {
	if !h.validProvider() {
		return false
	}
	list := Voices
	if len(h.AllowedVoices) > 0 {
		list = h.AllowedVoices
	}
	for _, candidate := range list {
		if candidate == voice {
			return true
		}
	}
	return false
}

// Preview returns a short spoken sample of one voice as base64 WAV audio.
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
		slog.WarnContext(r.Context(), "voice preview provider failed", "voice", in.Voice, "error", logging.ErrorClass(err))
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
	ctx, cancel := context.WithTimeout(ctx, geminiTimeout)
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
	if h.Synthesizer != nil {
		mime, data, err := h.Synthesizer.Synthesize(ctx, voice)
		if err != nil {
			f.err = err
		} else if len(data) == 0 || len(data) > maxAudioBytes {
			f.err = errors.New("unusable speech")
		} else {
			f.c = clip{mime: mime, data: data}
		}
	} else {
		f.c, f.err = h.geminiClip(ctx, voice)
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
