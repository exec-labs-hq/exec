package ossruntime

import (
	"context"
	"log/slog"
	"net/http"

	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/dictation"
	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/providers/openrouter"
	"github.com/exec/api/internal/media"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/usage"
	"github.com/exec/api/internal/voicelive"
	"github.com/exec/api/internal/voicepreview"
)

func buildOpenRouterGateway(
	gwCfg config.Gateway,
	apiKey string,
	shared *http.Transport,
	repo *usage.Repository,
	logger *slog.Logger,
	recorder *metrics.Registry,
) (*inference.Gateway, error) {
	var modelHTTP *http.Client
	if shared != nil {
		modelTransport := shared.Clone()
		modelTransport.ResponseHeaderTimeout = 0
		modelHTTP = &http.Client{Transport: modelTransport}
	}
	if repo == nil {
		repo = usage.NewRepository(nil)
	}
	client, err := openrouter.New(openrouter.Config{
		APIKey:     apiKey,
		BaseURL:    gwCfg.OpenRouter.BaseURL,
		AppURL:     gwCfg.OpenRouter.AppURL,
		AppTitle:   gwCfg.OpenRouter.AppTitle,
		HTTPClient: modelHTTP,
	})
	if err != nil {
		return nil, err
	}
	registry, err := inference.NewRegistry(client.Provider())
	if err != nil {
		return nil, err
	}
	return inference.NewGateway(inference.GatewayConfig{
		Registry: registry,
		Policy: inference.Policy{
			DefaultProvider: gwCfg.DefaultProvider,
			Aliases:         gwCfg.Aliases,
			Allowed:         gwCfg.AllowedModels,
			MaxOutputTokens: gwCfg.MaxOutputTokens,
		},
		Limits: inference.Limits{
			MaxConcurrent:  gwCfg.MaxConcurrentPerUser,
			MaxPerMinute:   gwCfg.MaxRequestsPerMinute,
			DailyBudgetUSD: gwCfg.DailyBudgetUSD,
		},
		Ledger:             repo,
		Idempotency:        repo,
		MediaBlobs:         repo,
		ReadOnlyMediaBlobs: !gwCfg.MediaBlobStore,
		Logger:             logger,
		Metrics:            recorder,
	})
}

func (r *Runtime) buildOpenRouter(apiKey string) (*openRouterBundle, error) {
	var (
		gw  *inference.Gateway
		err error
	)
	if r.cfg.BuildGateway != nil {
		gw, err = r.cfg.BuildGateway(apiKey)
	} else {
		gw, err = buildOpenRouterGateway(r.cfg.Inference.Gateway, apiKey, r.cfg.Transport, r.cfg.Usage, r.logger(), r.cfg.Metrics)
	}
	if err != nil {
		return nil, err
	}
	relay, err := dictation.New(dictation.Config{
		TranscribePCM: func(ctx context.Context, userID string, pcm []byte, language string, deliver func(string, error)) {
			gw.TranscribeDictation(ctx, inference.Owner{UserID: userID},
				openrouter.Name+":"+dictation.OpenRouterModel, pcm, language, deliver)
		},
		Logger:  r.logger(),
		Metrics: r.cfg.Metrics,
	})
	if err != nil {
		gw.Stop()
		return nil, err
	}
	return &openRouterBundle{
		gateway:   gw,
		inference: &handlers.Inference{Gateway: gw, Logger: r.logger()},
		media:     &media.Handler{Service: &media.Service{Gateway: gw}},
		dictation: &handlers.Dictation{Relay: relay},
	}, nil
}

func (r *Runtime) buildGemini(apiKey string) (*geminiBundle, error) {
	var httpClient *http.Client
	if r.cfg.Transport != nil {
		httpClient = &http.Client{Transport: r.cfg.Transport}
	}
	preview := &voicepreview.Handler{
		Provider:      voicepreview.ProviderGemini,
		APIKey:        apiKey,
		Model:         r.liveModel,
		AllowedVoices: r.liveVoices,
		UpstreamURL:   r.cfg.GeminiUpstreamURL,
		HTTP:          httpClient,
		Synthesizer:   r.cfg.PreviewSynthesizer,
	}
	voiceRelay, err := voicelive.New(voicelive.Config{
		Provider:      voicelive.ProviderGemini,
		APIKey:        apiKey,
		UpstreamURL:   r.cfg.GeminiUpstreamURL,
		Model:         r.liveModel,
		AllowedVoices: r.liveVoices,
		Logger:        r.logger(),
		Metrics:       r.cfg.Metrics,
	})
	if err != nil {
		return nil, err
	}
	var recorder dictation.UsageRecorder
	if r.cfg.Usage != nil {
		recorder = r.cfg.Usage
	}
	dictationRelay, err := dictation.New(dictation.Config{
		APIKey:      apiKey,
		UpstreamURL: r.cfg.GeminiUpstreamURL,
		Recorder:    recorder,
		Logger:      r.logger(),
		Metrics:     r.cfg.Metrics,
	})
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	return &geminiBundle{
		ctx:          ctx,
		cancel:       cancel,
		voiceLive:    &handlers.VoiceLive{Relay: voiceRelay},
		dictation:    &handlers.Dictation{Relay: dictationRelay},
		voicePreview: preview,
	}, nil
}
