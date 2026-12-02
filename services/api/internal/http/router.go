// Package http builds the Exec API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/runners"
	"github.com/go-chi/chi/v5"
)

type VoiceLiveHandler interface {
	Connect(nethttp.ResponseWriter, *nethttp.Request)
}

type DictationHandler interface {
	Connect(nethttp.ResponseWriter, *nethttp.Request)
}

type VoicePreviewHandler interface {
	Preview(nethttp.ResponseWriter, *nethttp.Request)
}

type InferenceHandler interface {
	Decide(nethttp.ResponseWriter, *nethttp.Request)
	Models(nethttp.ResponseWriter, *nethttp.Request)
	Chat(nethttp.ResponseWriter, *nethttp.Request)
}

type MediaHandler interface {
	Models(nethttp.ResponseWriter, *nethttp.Request)
	Images(nethttp.ResponseWriter, *nethttp.Request)
	Audio(nethttp.ResponseWriter, *nethttp.Request)
	Transcribe(nethttp.ResponseWriter, *nethttp.Request)
}

type OSSProvidersHandler interface {
	Get(nethttp.ResponseWriter, *nethttp.Request)
	Put(nethttp.ResponseWriter, *nethttp.Request)
}

type Dependencies struct {
	Authenticate          func(nethttp.Handler) nethttp.Handler
	AuthenticateInference func(nethttp.Handler) nethttp.Handler
	Webhook               *handlers.ClerkWebhook
	Usage                 *handlers.Usage
	VoiceLive             VoiceLiveHandler
	Dictation             DictationHandler
	VoicePreview          VoicePreviewHandler
	Orchestration         *handlers.Orchestration
	Runners               *runners.Handler
	Inference             InferenceHandler
	Media                 MediaHandler
	OSSProviders          OSSProvidersHandler
	Diagnostics           *observability.Recorder
	// Metrics records request metrics; MetricsIngest accepts desktop metric batches.
	Metrics       *metrics.Registry
	MetricsIngest *handlers.MetricsIngest
	// LoopbackOnly enforces loopback RemoteAddr and Host across every route on the router.
	LoopbackOnly bool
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
	if len(o) > 0 && o[0].LoopbackOnly {
		r.Use(authmw.RequireLoopback)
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
	if d.OSSProviders != nil {
		r.With(finiteRequest).Get("/v1/oss/providers", d.OSSProviders.Get)
		r.With(finiteRequest).Put("/v1/oss/providers", d.OSSProviders.Put)
	}
	if d.Runners != nil {
		r.Group(func(runner chi.Router) {
			runner.Use(finiteRequest)
			runner.Post("/v1/runner/challenges", d.Runners.CreateChallenge)
			runner.Post("/v1/runner/claim", d.Runners.Claim)
			runner.Post("/v1/runner/renew", d.Runners.Renew)
			runner.Get("/v1/runner/status", d.Runners.Status)
		})
	}
	if d.Authenticate != nil {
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
			if d.Runners != nil {
				p.Post("/v1/hosts/enrollments", d.Runners.CreateEnrollment)
				p.Get("/v1/hosts/enrollments", d.Runners.ListEnrollments)
				p.Post("/v1/hosts/enrollments/{enrollment_id}/revoke", d.Runners.RevokeEnrollment)
			}
		})
		if d.VoiceLive != nil {
			// The relay owns the deadlines for this long-lived socket.
			r.With(d.Authenticate).Get("/v1/voice/live", d.VoiceLive.Connect)
		}
		if d.Dictation != nil {
			// The dictation relay also bounds its socket independently.
			r.With(d.Authenticate).Get("/v1/dictation/live", d.Dictation.Connect)
		}
	}
	authInference := d.AuthenticateInference
	if authInference == nil {
		authInference = d.Authenticate
	}
	if authInference != nil {
		if d.Inference != nil {
			r.With(authInference, finiteRequest).Post("/v1/inference/decisions", d.Inference.Decide)
			r.With(authInference, finiteRequest).Get("/v1/inference/models", d.Inference.Models)
			// Chat owns its deadlines because a model may take longer than 15s.
			r.With(authInference).Post("/v1/inference/chat", d.Inference.Chat)
		}
		if d.Media != nil {
			r.With(authInference).Get("/v1/media/models", d.Media.Models)
			r.With(authInference).Post("/v1/media/images", d.Media.Images)
			r.With(authInference).Post("/v1/media/audio", d.Media.Audio)
			r.With(authInference).Post("/v1/media/transcribe", d.Media.Transcribe)
		}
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
		scoped.Delete("/builtin-role-routes/{role_id}", h.DeleteBuiltinRoleRoute)
		scoped.Get("/skills", h.ListSkills)
		scoped.Get("/skills/{skill_id}", h.GetSkill)
		scoped.Post("/skills", h.SaveSkill)
		scoped.Delete("/skills/{skill_id}", h.DeleteSkill)
	})
}
