// Package http builds the Exec API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/media"
	"github.com/exec/api/internal/metrics"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/organizations"
	"github.com/exec/api/internal/runners"
	"github.com/exec/api/internal/voicepreview"
	"github.com/go-chi/chi/v5"
)

type Dependencies struct {
	Authenticate          func(nethttp.Handler) nethttp.Handler
	AuthenticateInference func(nethttp.Handler) nethttp.Handler
	Webhook               *handlers.ClerkWebhook
	Usage                 *handlers.Usage
	VoiceLive             *handlers.VoiceLive
	VoicePreview          *voicepreview.Handler
	Organizations         *handlers.Organizations
	OrganizationUsage     *handlers.OrganizationUsage
	Orchestration         *handlers.Orchestration
	Runners               *runners.Handler
	Inference             *handlers.Inference
	Media                 *media.Handler
	// OrganizationMemberships authorizes routes that act on a user's own data
	// inside an organization they belong to but may not have active.
	OrganizationMemberships authmw.OrganizationMembership
	Diagnostics             *observability.Recorder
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
	if d.Runners != nil {
		r.Group(func(runner chi.Router) {
			runner.Use(finiteRequest)
			runner.Post("/v1/runner/challenges", d.Runners.CreateChallenge)
			runner.Post("/v1/runner/claim", d.Runners.Claim)
			runner.Post("/v1/runner/renew", d.Runners.Renew)
			runner.Get("/v1/runner/status", d.Runners.Status)
		})
	}
	authInference := d.AuthenticateInference
	if authInference == nil {
		authInference = d.Authenticate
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
			if d.Organizations != nil {
				mountOrganizations(p, d.Organizations, d.OrganizationUsage, d.OrganizationMemberships)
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
			// A voice session is a long-lived socket the relay bounds itself, so it sits outside
			// finiteRequest like chat does.
			r.With(d.Authenticate).Get("/v1/voice/live", d.VoiceLive.Connect)
		}
	}
	if authInference != nil {
		if d.Inference != nil {
			r.With(authInference, finiteRequest).Post("/v1/inference/decisions", d.Inference.Decide)
			r.With(authInference, finiteRequest).Get("/v1/inference/models", d.Inference.Models)
			// Chat is authenticated but outside finiteRequest: a model may take
			// longer than 15s, so the handler owns its own deadlines.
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

// mountOrchestration registers the org-scoped delegation configuration routes.
// Settings, roles, and skills are shared team state, so reads require an active
// member (orchestration.read) and writes require orchestration.write. There is
// no per-item ownership: a role or skill belongs to the organization, not to the
// member who created it.
func mountOrchestration(r chi.Router, h *handlers.Orchestration) {
	r.Route("/v1/organizations/{organization_id}/orchestration", func(scoped chi.Router) {
		scoped.Use(authmw.RequireActiveOrganization)
		scoped.With(capability(organizations.CapabilityOrchestrationRead)).Get("/settings", h.GetSettings)
		scoped.With(capability(organizations.CapabilityOrchestrationWrite)).Put("/settings", h.UpdateSettings)
		scoped.With(capability(organizations.CapabilityOrchestrationRead)).Get("/roles", h.ListRoles)
		scoped.With(capability(organizations.CapabilityOrchestrationWrite)).Post("/roles", h.SaveRole)
		scoped.With(capability(organizations.CapabilityOrchestrationWrite)).Delete("/roles/{role_id}", h.DeleteRole)
		scoped.With(capability(organizations.CapabilityOrchestrationRead)).Get("/builtin-role-routes", h.ListBuiltinRoleRoutes)
		scoped.With(capability(organizations.CapabilityOrchestrationWrite)).Put("/builtin-role-routes/{role_id}", h.SaveBuiltinRoleRoute)
		scoped.With(capability(organizations.CapabilityOrchestrationRead)).Get("/skills", h.ListSkills)
		scoped.With(capability(organizations.CapabilityOrchestrationRead)).Get("/skills/{skill_id}", h.GetSkill)
		scoped.With(capability(organizations.CapabilityOrchestrationWrite)).Post("/skills", h.SaveSkill)
		scoped.With(capability(organizations.CapabilityOrchestrationWrite)).Delete("/skills/{skill_id}", h.DeleteSkill)
	})
}

// mountOrganizations registers the two organization route classes.
//
// User-authenticated routes only need a verified subject, because a user with
// no organization must still be able to bootstrap and create one.
// Organization-scoped routes additionally require that the path organization
// equals the signed active organization, plus the capability for that action.
func mountOrganizations(r chi.Router, h *handlers.Organizations, usage *handlers.OrganizationUsage, memberships authmw.OrganizationMembership) {
	r.Get("/v1/organizations/bootstrap", h.Bootstrap)
	r.Get("/v1/organizations", h.List)
	r.Post("/v1/organizations", h.Create)
	r.Get("/v1/organization-mutations/{operation_id}", h.MutationStatus)

	// Usage ingestion is authorized by membership rather than by the active
	// organization. A usage event belongs to the Workspace that was active when
	// the work happened, and it may arrive long after the person switched, so
	// requiring it to match the current claim would reject and destroy real
	// usage. It is mounted before the scoped group so the stricter gate below
	// cannot capture it.
	if usage != nil && memberships != nil {
		r.With(authmw.RequireOrganizationMembership(memberships)).
			Post("/v1/organizations/{organization_id}/usage/events", usage.Record)
	}

	r.Route("/v1/organizations/{organization_id}", func(scoped chi.Router) {
		scoped.Use(authmw.RequireActiveOrganization)

		scoped.With(capability(organizations.CapabilityOrganizationRead)).Get("/", h.Get)
		scoped.With(capability(organizations.CapabilityOrganizationUpdate)).Patch("/", h.Update)
		// Archive is a state transition, not resource deletion, so it is a POST.
		scoped.With(capability(organizations.CapabilityOrganizationArchive)).Post("/archive", h.Archive)

		scoped.With(capability(organizations.CapabilityMembersRead)).Get("/members", h.ListMembers)
		scoped.With(capability(organizations.CapabilityMembersManage)).Patch("/members/{user_id}", h.UpdateMember)
		scoped.With(capability(organizations.CapabilityMembersManage)).Delete("/members/{user_id}", h.RemoveMember)

		scoped.With(capability(organizations.CapabilityInvitationsRead)).Get("/invitations", h.ListInvitations)
		scoped.With(capability(organizations.CapabilityMembersInvite)).Post("/invitations", h.Invite)
		scoped.With(capability(organizations.CapabilityInvitationsManage)).
			Post("/invitations/{invitation_id}/revoke", h.RevokeInvitation)

		scoped.With(capability(organizations.CapabilityOrganizationRead)).Get("/domains", h.ListDomains)

		if usage != nil {
			// usage.read_self is the floor; the handler narrows an admin query to
			// the caller unless they also hold usage.read_all.
			scoped.With(capability(organizations.CapabilityUsageReadSelf)).Get("/usage", usage.Get)
		}
	})
}

func capability(required organizations.Capability) func(nethttp.Handler) nethttp.Handler {
	return authmw.RequireCapability(required)
}
