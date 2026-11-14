// Package voicelive connects authenticated desktop voice sessions to server-owned providers.
// Gemini frames are normalized into Exec's existing voice contract; the legacy OpenAI path
// remains available to existing callers. Both paths enforce session limits and keep keys here.
package voicelive

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	// DefaultUpstream is the GPT-Live endpoint.
	DefaultUpstream = "wss://api.openai.com/v1/live/sessions"
	// DefaultModel is the only model the relay serves unless configured otherwise.
	DefaultModel = "gpt-live-1"
	// DefaultDelegateModel calls the functions the voice hands work to. Measured on 2026-11-08: the
	// first call arrives about 0.9 s after the person stops talking, against 2.3 s for gpt-5-mini.
	DefaultDelegateModel = "gpt-5.1"

	startTimeout    = 10 * time.Second
	maxClientFrame  = 256 << 10
	maxUpstreamSize = 4 << 20
)

// Config holds everything the relay needs. The zero value of each optional field has a safe default.
type Config struct {
	// Provider is ProviderOpenAI (the default) or ProviderGemini. APIKey is that provider's key.
	Provider    string
	APIKey      string
	UpstreamURL string
	Model       string
	// DelegateModel is the model behind the voice that calls functions. Never chosen by a caller.
	DelegateModel string
	AllowedVoices []string
	// MaxSession ends any session after this long, bounding the cost of a stuck client.
	MaxSession time.Duration
	// IdleTimeout ends a session the client has sent nothing to for this long.
	IdleTimeout time.Duration
	// MaxPerUser caps simultaneous sessions for one person.
	MaxPerUser int
	Logger     *slog.Logger
}

// ErrBusy means the person already has the maximum number of live sessions.
var ErrBusy = errors.New("too many live voice sessions")

// Relay serves voice sessions. Safe for concurrent use.
type Relay struct {
	cfg   Config
	mu    sync.Mutex
	slots map[string]int
}

// New applies defaults and returns a relay. It reports a configuration with no API key as an error
// so the server never exposes a route that cannot work.
func New(cfg Config) (*Relay, error) {
	if cfg.APIKey == "" {
		return nil, errors.New("voice live is not configured")
	}
	switch cfg.Provider {
	case "", ProviderOpenAI:
		cfg.Provider = ProviderOpenAI
	case ProviderGemini:
	default:
		return nil, errors.New("unknown voice live provider")
	}
	gemini := cfg.Provider == ProviderGemini
	if cfg.UpstreamURL == "" {
		cfg.UpstreamURL = map[bool]string{false: DefaultUpstream, true: GeminiUpstreamURL}[gemini]
	}
	if cfg.Model == "" {
		cfg.Model = map[bool]string{false: DefaultModel, true: GeminiModel}[gemini]
	}
	if gemini {
		var err error
		if cfg.Model, cfg.AllowedVoices, err = GeminiConfig(cfg.Model, cfg.AllowedVoices); err != nil {
			return nil, err
		}
	}
	if cfg.DelegateModel == "" {
		cfg.DelegateModel = DefaultDelegateModel
	}
	if len(cfg.AllowedVoices) == 0 {
		cfg.AllowedVoices = []string{"marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"}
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
	return &Relay{cfg: cfg, slots: map[string]int{}}, nil
}

// Acquire reserves one of the person's session slots. Call the returned function when done.
func (r *Relay) Acquire(userID string) (release func(), err error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.slots[userID] >= r.cfg.MaxPerUser {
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
		return
	}
	defer func() { _ = client.CloseNow() }()
	client.SetReadLimit(maxClientFrame)

	started := time.Now()
	ctx, cancel := context.WithTimeout(req.Context(), r.cfg.MaxSession)
	defer cancel()

	if r.cfg.Provider == ProviderGemini {
		r.serveGemini(ctx, client, userID, started)
		return
	}
	upstream, err := r.open(ctx, client)
	if err != nil {
		r.cfg.Logger.Warn("voice live open failed", "user", userID, "error", err)
		return
	}
	defer func() { _ = upstream.CloseNow() }()

	var usageSeconds atomic.Int64
	var lastClient atomic.Int64
	lastClient.Store(time.Now().UnixNano())
	reason := make(chan string, 3)
	go func() { reason <- r.up(ctx, client, upstream, &lastClient) }()
	go func() { reason <- r.down(ctx, client, upstream, &usageSeconds) }()
	go func() { reason <- r.idle(ctx, &lastClient) }()

	ended := <-reason
	cancel()
	_ = client.Close(websocket.StatusNormalClosure, "")
	_ = upstream.Close(websocket.StatusNormalClosure, "")
	r.cfg.Logger.Info("voice live ended", "user", userID, "reason", ended,
		"wall_seconds", int(time.Since(started).Seconds()), "voice_seconds", usageSeconds.Load())
}

// open reads and checks the caller's start frame, then dials upstream and sends the rebuilt start.
func (r *Relay) open(ctx context.Context, client *websocket.Conn) (*websocket.Conn, error) {
	startCtx, stop := context.WithTimeout(ctx, startTimeout)
	defer stop()
	_, raw, err := client.Read(startCtx)
	if err != nil {
		return nil, err
	}
	start, err := sanitizeStart(raw, r.cfg)
	if err != nil {
		reject(ctx, client, "invalid_start", err.Error())
		return nil, err
	}
	// The handshake response body is owned and closed by the websocket library.
	//nolint:bodyclose
	upstream, _, err := websocket.Dial(startCtx, r.cfg.UpstreamURL, &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + r.cfg.APIKey}},
	})
	if err != nil {
		reject(ctx, client, "live_unavailable", "Voice is temporarily unavailable.")
		return nil, err
	}
	upstream.SetReadLimit(maxUpstreamSize)
	if err := upstream.Write(startCtx, websocket.MessageText, start); err != nil {
		_ = upstream.CloseNow()
		reject(ctx, client, "live_unavailable", "Voice is temporarily unavailable.")
		return nil, err
	}
	return upstream, nil
}

func (r *Relay) up(ctx context.Context, client, upstream *websocket.Conn, lastClient *atomic.Int64) string {
	for {
		kind, data, err := client.Read(ctx)
		if err != nil {
			return "client_closed"
		}
		lastClient.Store(time.Now().UnixNano())
		if kind != websocket.MessageText || !allowedClientEvent(data) {
			reject(ctx, client, "unsupported_event", "That message is not supported.")
			continue
		}
		if presenceEvent(data) {
			continue // the relay's own floor signal; the OpenAI-style upstream has no such event
		}
		if err := upstream.Write(ctx, websocket.MessageText, data); err != nil {
			return "upstream_closed"
		}
	}
}

func (r *Relay) down(ctx context.Context, client, upstream *websocket.Conn, usageSeconds *atomic.Int64) string {
	for {
		_, data, err := upstream.Read(ctx)
		if err != nil {
			return "upstream_closed"
		}
		out := r.observe(data, usageSeconds)
		if err := client.Write(ctx, websocket.MessageText, out); err != nil {
			return "client_closed"
		}
	}
}

// observe records the voice time the service reports, and replaces provider error text with a
// generic message. The code and the command it answers are kept, so the client can still react.
func (r *Relay) observe(data []byte, usageSeconds *atomic.Int64) []byte {
	var frame struct {
		Type  string `json:"type"`
		Usage struct {
			Seconds float64 `json:"seconds"`
		} `json:"usage"`
		Error map[string]any `json:"error"`
	}
	if json.Unmarshal(data, &frame) != nil {
		return data
	}
	switch frame.Type {
	case "session.usage.updated", "session.closed":
		if s := int64(math.Ceil(frame.Usage.Seconds)); s > usageSeconds.Load() {
			usageSeconds.Store(s)
		}
	case "error":
		r.cfg.Logger.Warn("voice live upstream error", "detail", frame.Error)
		if frame.Error == nil {
			return data
		}
		frame.Error["message"] = "The voice service reported an error."
		if scrubbed, err := json.Marshal(map[string]any{"type": "error", "error": frame.Error}); err == nil {
			return scrubbed
		}
	}
	return data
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
