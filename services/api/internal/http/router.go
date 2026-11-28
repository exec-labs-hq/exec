// Package http builds the Exec API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/media"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/voicepreview"
	"github.com/go-chi/chi/v5"
)

type Dependencies struct {
	Authenticate  func(nethttp.Handler) nethttp.Handler
	Webhook       *handlers.ClerkWebhook
	Usage         *handlers.Usage
	VoiceLive     *handlers.VoiceLive
	Dictation     *handlers.Dictation
	VoicePreview  *voicepreview.Handler
	Orchestration *handlers.Orchestration
	Inference     *handlers.Inference
	Media         *media.Handler
	Diagnostics   *observability.Recorder
	// Metrics records request metrics; MetricsIngest accepts desktop metric batches.
	Metrics       *metrics.Registry
	MetricsIngest *handlers.MetricsIngest
}

func NewRouter(o ...Dependencies) nethttp.Handler {
	r := chi.NewRouter()
	var diagnostics *observability.Recorder
	if len(o) > 0 {
		diagnostics = o[0].Diagnostics
	}
	r.Use(requestID)
	if diagnostics != nil {
		r.Use(diagnostics.HTTP)
	}
	r.Use(recoverPanics(diagnostics))
	if len(o) > 0 {
		// Inside the recovery middleware, so a panic reaches the metrics first.
		r.Use(o[0].Metrics.HTTP)
	}
	r.Get("/health", handlers.Health)
	mountBrowserCompletion(r)
	if len(o) == 0 {
		return r
	}
	d := o[0]
	if d.Webhook != nil {
		r.With(finiteRequest).Post("/v1/webhooks/clerk", d.Webhook.Handle)
	}
	if d.Authenticate == nil {
		return r
	}
	r.Group(func(p chi.Router) {
		p.Use(d.Authenticate)
		p.Use(finiteRequest)
		if d.MetricsIngest != nil {
			p.Post("/v1/telemetry/metrics", d.MetricsIngest.Handle)
		}
		if d.Usage != nil {
			p.Get("/v1/usage", d.Usage.Get)
			p.Post("/v1/usage/events", d.Usage.Record)
		}
		if d.VoicePreview != nil {
			p.Post("/v1/voice/preview", d.VoicePreview.Preview)
		}
		if d.Orchestration != nil {
			mountOrchestration(p, d.Orchestration)
		}
		if d.Inference != nil {
			p.Post("/v1/inference/decisions", d.Inference.Decide)
			p.Get("/v1/inference/models", d.Inference.Models)
		}
	})
	if d.Inference != nil {
		// Chat is authenticated but outside finiteRequest: a model may take
		// longer than 15s, so the handler owns its own deadlines.
		r.With(d.Authenticate).Post("/v1/inference/chat", d.Inference.Chat)
	}
	if d.VoiceLive != nil {
		// A voice session is a long-lived socket the relay bounds itself, so it sits outside
		// finiteRequest like chat does.
		r.With(d.Authenticate).Get("/v1/voice/live", d.VoiceLive.Connect)
	}
	if d.Dictation != nil {
		// Like a voice session, a dictation socket is long-lived and bounded by its relay.
		r.With(d.Authenticate).Get("/v1/dictation/live", d.Dictation.Connect)
	}
	if d.Media != nil {
		r.With(d.Authenticate).Get("/v1/media/models", d.Media.Models)
		r.With(d.Authenticate).Post("/v1/media/images", d.Media.Images)
		r.With(d.Authenticate).Post("/v1/media/audio", d.Media.Audio)
		r.With(d.Authenticate).Post("/v1/media/transcribe", d.Media.Transcribe)
	}
	return r
}

// mountOrchestration registers the delegation configuration routes. Settings,
// roles, and skills belong to the signed-in user, who may read and write all of
// them.
func mountOrchestration(r chi.Router, h *handlers.Orchestration) {
	r.Route("/v1/orchestration", func(scoped chi.Router) {
		scoped.Get("/settings", h.GetSettings)
		scoped.Put("/settings", h.UpdateSettings)
		scoped.Get("/roles", h.ListRoles)
		scoped.Post("/roles", h.SaveRole)
		scoped.Delete("/roles/{role_id}", h.DeleteRole)
		scoped.Get("/builtin-role-routes", h.ListBuiltinRoleRoutes)
		scoped.Put("/builtin-role-routes/{role_id}", h.SaveBuiltinRoleRoute)
		scoped.Get("/skills", h.ListSkills)
		scoped.Get("/skills/{skill_id}", h.GetSkill)
		scoped.Post("/skills", h.SaveSkill)
		scoped.Delete("/skills/{skill_id}", h.DeleteSkill)
	})
}
