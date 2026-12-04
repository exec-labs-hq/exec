// Package ossruntime manages hot-reloadable OpenRouter and Gemini providers in Open-Source Mode.
package ossruntime

import (
	"context"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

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
	dictation *handlers.Dictation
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
	dictation  atomic.Pointer[dictationRoute]

	mu            sync.Mutex
	openRouterKey string
	geminiKey     string
	providersETag string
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
	r.setDictationLocked(nil)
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
