// Package dictation relays push-to-talk takes from the desktop to a speech-to-text provider.
// The desktop streams PCM while the key is held, and the relay delivers one final transcript
// after release. A partial can be revised and a paste cannot be taken back.
package dictation

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/voicelive"
)

// Model is the Gemini streaming transcription model.
const Model = "gemini-3.5-transcribe-live"

const keyHeader = "x-goog-api-key"

// UsageRecorder stores what a take consumed. The relay, not the desktop, reports it, so a client
// cannot skip it. *usage.Repository satisfies it.
type UsageRecorder interface {
	RecordRealtime(ctx context.Context, userID string, events []usage.RealtimeEvent) error
}

// Config holds everything the relay needs. The zero value of each optional field has a safe default.
type Config struct {
	APIKey      string
	UpstreamURL string
	// TranscribePCM submits a released take in the OSS alternative to Gemini Live.
	// The function delivers one result before settling its ledger entry. Configure
	// exactly one path. The authenticated user ID is supplied by the relay.
	TranscribePCM func(ctx context.Context, userID string, pcm []byte, language string, deliver func(string, error))
	// MaxPerUser caps simultaneous sockets for one person (the desktop holds one warm socket).
	MaxPerUser int
	// MaxTake bounds one take's audio, so a stuck key cannot run up cost.
	MaxTake time.Duration
	// FinalTimeout is how long the relay waits for the final transcript after the key is released.
	FinalTimeout time.Duration
	// DialTimeout bounds connecting to Google and its setup reply.
	DialTimeout time.Duration
	// IdleTimeout closes a socket the desktop has sent nothing to. The desktop reconnects on demand.
	IdleTimeout time.Duration
	// MaxSession ends any socket after this long, however busy.
	MaxSession time.Duration
	// MaxTakesPerUpstream and MaxUpstreamAge retire a Google session between takes, so its
	// context never grows without bound.
	MaxTakesPerUpstream int
	MaxUpstreamAge      time.Duration
	Recorder            UsageRecorder
	Logger              *slog.Logger
	// Metrics records takes and finalize latency. Nil records nothing.
	Metrics *metrics.Registry
}

// ErrBusy means the person already has the maximum number of dictation sockets.
var ErrBusy = errors.New("too many dictation sessions")

// Relay serves dictation sockets. Safe for concurrent use.
type Relay struct {
	cfg        Config
	mu         sync.Mutex
	slots      map[string]int
	accounting chan struct{}
}

// New applies defaults and requires exactly one transcription provider.
func New(cfg Config) (*Relay, error) {
	if (cfg.APIKey != "") == (cfg.TranscribePCM != nil) {
		return nil, errors.New("dictation requires exactly one provider")
	}
	if cfg.APIKey != "" && cfg.UpstreamURL == "" {
		cfg.UpstreamURL = voicelive.GeminiUpstreamURL
	}
	cfg.MaxPerUser = orDefault(cfg.MaxPerUser, 2)
	cfg.MaxTake = orDefault(cfg.MaxTake, 130*time.Second)
	if cfg.TranscribePCM != nil {
		cfg.FinalTimeout = orDefault(cfg.FinalTimeout, 8*time.Second)
	} else {
		cfg.FinalTimeout = orDefault(cfg.FinalTimeout, 2*time.Second)
	}
	cfg.DialTimeout = orDefault(cfg.DialTimeout, 8*time.Second)
	cfg.IdleTimeout = orDefault(cfg.IdleTimeout, 2*time.Minute)
	cfg.MaxSession = orDefault(cfg.MaxSession, 30*time.Minute)
	cfg.MaxTakesPerUpstream = orDefault(cfg.MaxTakesPerUpstream, 20)
	cfg.MaxUpstreamAge = orDefault(cfg.MaxUpstreamAge, 10*time.Minute)
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	return &Relay{cfg: cfg, slots: map[string]int{}, accounting: make(chan struct{}, maxAccountingInFlight)}, nil
}

func orDefault[T int | time.Duration](value, fallback T) T {
	if value <= 0 {
		return fallback
	}
	return value
}

// ValidLanguage reports whether lang is empty (detect the language) or a BCP-47 tag.
func ValidLanguage(lang string) bool { return lang == "" || language.MatchString(lang) }

// Acquire reserves one of the person's socket slots. Call the returned function when done.
func (r *Relay) Acquire(userID string) (release func(), err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.slots[userID] >= r.cfg.MaxPerUser {
		r.cfg.Metrics.Inc(metrics.APIDictationTakesTotal, metrics.Labels{"outcome": outcomeBusy})
		return nil, ErrBusy
	}
	r.slots[userID]++
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.slots[userID]--; r.slots[userID] <= 0 {
			delete(r.slots, userID)
		}
	}, nil
}

// Serve upgrades the request and relays takes until the desktop or a limit ends the socket.
// lang is "" to detect the language, and must have passed ValidLanguage.
func (r *Relay) Serve(w http.ResponseWriter, req *http.Request, userID, lang string) {
	client, err := websocket.Accept(w, req, nil)
	if err != nil {
		r.cfg.Logger.WarnContext(req.Context(), "dictation upgrade failed")
		return
	}
	client.SetReadLimit(maxFrameBytes)

	ctx, cancel := context.WithTimeout(req.Context(), r.cfg.MaxSession)
	defer cancel()
	s := newSession(r.cfg, client, userID, lang)
	s.accounting = r.accounting
	s.run(ctx)
}
