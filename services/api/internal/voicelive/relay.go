// Package voicelive connects authenticated desktop voice sessions to a server-owned
// ProviderAdapter. Gemini 3.8 Live is the sole configured provider; frames are normalized into
// Exec's session.* voice contract while session limits and credentials stay on the server.
package voicelive

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/metrics"
)

const (
	startTimeout    = 10 * time.Second
	maxClientFrame  = 512 << 10
	maxUpstreamSize = 4 << 20
)

// ProviderAdapter executes one upgraded WebSocket voice session against a provider.
type ProviderAdapter interface {
	ServeSession(ctx context.Context, r *Relay, client *websocket.Conn, userID string, started time.Time)
}

// Config holds everything the relay needs. The zero value of each optional field has a safe default.
type Config struct {
	// Provider must be empty or ProviderGemini.
	Provider      string
	APIKey        string
	UpstreamURL   string
	Model         string
	AllowedVoices []string
	// Adapter overrides the default Gemini adapter in tests.
	Adapter ProviderAdapter
	// MaxSession ends any session after this long, bounding the cost of a stuck client.
	MaxSession time.Duration
	// IdleTimeout ends a session the client has sent nothing to for this long.
	IdleTimeout time.Duration
	// MaxPerUser caps simultaneous sessions for one person.
	MaxPerUser int
	Logger     *slog.Logger
	// Metrics records session counts and durations. Nil records nothing.
	Metrics *metrics.Registry
}

// ErrBusy means the person already has the maximum number of live sessions.
var ErrBusy = errors.New("too many live voice sessions")

// Relay serves voice sessions through a ProviderAdapter. Safe for concurrent use.
type Relay struct {
	cfg     Config
	adapter ProviderAdapter
	mu      sync.Mutex
	slots   map[string]int
}

// New applies defaults and returns a relay. It reports a configuration with no API key as an error
// so the server never exposes a route that cannot work.
func New(cfg Config) (*Relay, error) {
	if cfg.APIKey == "" && cfg.Adapter == nil {
		return nil, errors.New("voice live is not configured")
	}
	switch cfg.Provider {
	case "", ProviderGemini:
		cfg.Provider = ProviderGemini
	default:
		return nil, errors.New("unknown voice live provider")
	}
	if cfg.UpstreamURL == "" {
		cfg.UpstreamURL = GeminiUpstreamURL
	}
	var err error
	if cfg.Model, cfg.AllowedVoices, err = GeminiConfig(cfg.Model, cfg.AllowedVoices); err != nil {
		return nil, err
	}
	if cfg.MaxSession <= 0 {
		cfg.MaxSession = 30 * time.Minute
	}
	if cfg.IdleTimeout <= 0 {
		cfg.IdleTimeout = 10 * time.Minute
	}
	if cfg.MaxPerUser <= 0 {
		cfg.MaxPerUser = 2
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	adapter := cfg.Adapter
	if adapter == nil {
		adapter = geminiAdapter{}
	}
	return &Relay{cfg: cfg, adapter: adapter, slots: map[string]int{}}, nil
}

// Acquire reserves one of the person's session slots. Call the returned function when done.
func (r *Relay) Acquire(userID string) (release func(), err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.slots[userID] >= r.cfg.MaxPerUser {
		r.recordRefusal("busy")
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

// Serve upgrades the request and relays one session until either side ends it.
func (r *Relay) Serve(w http.ResponseWriter, req *http.Request, userID string) {
	client, err := websocket.Accept(w, req, nil)
	if err != nil {
		r.cfg.Logger.WarnContext(req.Context(), "voice live upgrade failed", "reason", "client_read_failed")
		return
	}
	defer func() { _ = client.CloseNow() }()
	client.SetReadLimit(maxClientFrame)

	started := time.Now()
	ctx, cancel := context.WithTimeout(req.Context(), r.cfg.MaxSession)
	defer cancel()
	r.cfg.Metrics.Add(metrics.APIVoiceSessionsActive, 1, nil)
	defer r.cfg.Metrics.Add(metrics.APIVoiceSessionsActive, -1, nil)

	r.adapter.ServeSession(ctx, r, client, userID, started)
}

func (r *Relay) idle(ctx context.Context, lastClient *atomic.Int64) string {
	tick := time.NewTicker(max(r.cfg.IdleTimeout/4, time.Millisecond))
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return "session_limit"
		case <-tick.C:
			if time.Since(time.Unix(0, lastClient.Load())) >= r.cfg.IdleTimeout {
				return "idle"
			}
		}
	}
}

func reject(ctx context.Context, client *websocket.Conn, code, message string) {
	frame, _ := json.Marshal(map[string]any{"type": "error", "error": map[string]any{"code": code, "message": message}})
	wctx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	_ = client.Write(wctx, websocket.MessageText, frame)
}
