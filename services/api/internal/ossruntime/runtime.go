// Package ossruntime manages hot-reloadable OpenRouter and Gemini providers in Open-Source Mode.
package ossruntime

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/media"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/voicelive"
	"github.com/exec/api/internal/voicepreview"
)

const maxAPIKeyLength = 512

var (
	// ErrInvalidAPIKey indicates an API key failed length or control-character validation.
	ErrInvalidAPIKey  = errors.New("invalid api key")
	errRuntimeStopped = errors.New("oss runtime is shutting down")
)

// ProvidersStatus is the JSON representation returned by GET and PUT /v1/oss/providers.
type ProvidersStatus struct {
	OSSMode              bool `json:"oss_mode"`
	GeminiConfigured     bool `json:"gemini_configured"`
	OpenRouterConfigured bool `json:"openrouter_configured"`
}

// Config configures a hot-reloadable OSS Runtime.
type Config struct {
	Inference          config.Inference
	Transport          *http.Transport
	Usage              *usage.Repository
	Logger             *slog.Logger
	Metrics            *metrics.Registry
	DrainGrace         time.Duration
	BuildGateway       func(openRouterAPIKey string) (*inference.Gateway, error)
	GeminiUpstreamURL  string
	PreviewSynthesizer voicepreview.Synthesizer
	// Tokens verifies the per-user local bearer on the provider configuration endpoints.
	Tokens authmw.OSSTokenVerifier
}

type openRouterBundle struct {
	gateway   *inference.Gateway
	inference *handlers.Inference
	media     *media.Handler
}

type geminiBundle struct {
	// ctx ends when this bundle's key is replaced or removed; live sessions are bound to it.
	ctx          context.Context
	cancel       context.CancelFunc
	voiceLive    *handlers.VoiceLive
	dictation    *handlers.Dictation
	voicePreview *voicepreview.Handler
}

// Runtime atomically swaps live OpenRouter and Gemini provider bundles at runtime.
type Runtime struct {
	cfg        Config
	liveModel  string
	liveVoices []string

	openRouter atomic.Pointer[openRouterBundle]
	gemini     atomic.Pointer[geminiBundle]

	mu            sync.Mutex
	openRouterKey string
	geminiKey     string
	stopped       bool
	retiring      map[*inference.Gateway]*time.Timer
}

// New validates voice configuration and initializes the OSS runtime with any startup keys.
func New(cfg Config) (*Runtime, error) {
	liveModel, liveVoices, err := voicelive.GeminiConfig(cfg.Inference.LiveModel, cfg.Inference.LiveAllowedVoices)
	if err != nil {
		return nil, err
	}
	rt := &Runtime{
		cfg:        cfg,
		liveModel:  liveModel,
		liveVoices: liveVoices,
		retiring:   map[*inference.Gateway]*time.Timer{},
	}
	if _, err := rt.Update(cfg.Inference.GeminiAPIKey, cfg.Inference.Gateway.OpenRouter.APIKey); err != nil {
		return nil, err
	}
	return rt, nil
}

func (r *Runtime) logger() *slog.Logger {
	if r.cfg.Logger != nil {
		return r.cfg.Logger
	}
	return slog.Default()
}

// Status reports current provider readiness without exposing credentials.
func (r *Runtime) Status() ProvidersStatus {
	return ProvidersStatus{
		OSSMode:              true,
		GeminiConfigured:     r.gemini.Load() != nil,
		OpenRouterConfigured: r.openRouter.Load() != nil,
	}
}

// Update validates and atomically applies new Gemini and OpenRouter API keys.
// An empty key immediately disables that provider; a changed OpenRouter key drains the prior gateway.
func (r *Runtime) Update(rawGeminiKey, rawOpenRouterKey string) (ProvidersStatus, error) {
	geminiKey, err := normalizeAPIKey(rawGeminiKey)
	if err != nil {
		return ProvidersStatus{}, err
	}
	openRouterKey, err := normalizeAPIKey(rawOpenRouterKey)
	if err != nil {
		return ProvidersStatus{}, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if r.stopped {
		return ProvidersStatus{}, errRuntimeStopped
	}

	orChanged := openRouterKey != r.openRouterKey
	var nextOR *openRouterBundle
	if orChanged && openRouterKey != "" {
		nextOR, err = r.buildOpenRouter(openRouterKey)
		if err != nil {
			return ProvidersStatus{}, err
		}
	}

	gemChanged := geminiKey != r.geminiKey
	var nextGem *geminiBundle
	if gemChanged && geminiKey != "" {
		nextGem, err = r.buildGemini(geminiKey)
		if err != nil {
			if nextOR != nil {
				nextOR.gateway.Stop()
			}
			return ProvidersStatus{}, err
		}
	}

	if orChanged {
		prev := r.openRouter.Swap(nextOR)
		r.openRouterKey = openRouterKey
		if prev != nil && prev.gateway != nil {
			r.retireGatewayLocked(prev.gateway)
		}
	}
	if gemChanged {
		prev := r.gemini.Swap(nextGem)
		r.geminiKey = geminiKey
		if prev != nil {
			prev.cancel()
		}
	}

	return ProvidersStatus{
		OSSMode:              true,
		GeminiConfigured:     geminiKey != "",
		OpenRouterConfigured: openRouterKey != "",
	}, nil
}

func (r *Runtime) retireGatewayLocked(gw *inference.Gateway) {
	grace := r.cfg.DrainGrace
	if grace <= 0 {
		go gw.Stop()
		return
	}
	r.retiring[gw] = time.AfterFunc(grace, func() {
		gw.Stop()
		r.mu.Lock()
		delete(r.retiring, gw)
		r.mu.Unlock()
	})
}

// Shutdown drains and stops the active gateway and any retiring gateways.
func (r *Runtime) Shutdown(drainGrace time.Duration) {
	r.mu.Lock()
	r.stopped = true
	if gem := r.gemini.Swap(nil); gem != nil {
		gem.cancel()
	}
	var active *inference.Gateway
	if cur := r.openRouter.Load(); cur != nil {
		active = cur.gateway
	}
	pending := make([]*inference.Gateway, 0, len(r.retiring))
	for gw, timer := range r.retiring {
		timer.Stop()
		pending = append(pending, gw)
	}
	clear(r.retiring)
	r.mu.Unlock()

	if (active != nil || len(pending) > 0) && drainGrace > 0 {
		time.Sleep(drainGrace)
	}
	if active != nil {
		active.Stop()
	}
	for _, gw := range pending {
		gw.Stop()
	}
}

func (r *Runtime) Inference() *InferenceAdapter       { return &InferenceAdapter{rt: r} }
func (r *Runtime) Media() *MediaAdapter               { return &MediaAdapter{rt: r} }
func (r *Runtime) VoiceLive() *VoiceLiveAdapter       { return &VoiceLiveAdapter{rt: r} }
func (r *Runtime) Dictation() *DictationAdapter       { return &DictationAdapter{rt: r} }
func (r *Runtime) VoicePreview() *VoicePreviewAdapter { return &VoicePreviewAdapter{rt: r} }
func (r *Runtime) Providers() *ProvidersHandler       { return &ProvidersHandler{rt: r} }

func normalizeAPIKey(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	if len(trimmed) > maxAPIKeyLength {
		return "", ErrInvalidAPIKey
	}
	for _, ch := range trimmed {
		if unicode.IsControl(ch) {
			return "", ErrInvalidAPIKey
		}
	}
	return trimmed, nil
}
