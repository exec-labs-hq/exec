// Package http builds the Exec API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/observability"
	"github.com/exec/api/internal/organizations"
	"github.com/go-chi/chi/v5"
)

type Dependencies struct {
	Authenticate      func(nethttp.Handler) nethttp.Handler
	Webhook           *handlers.ClerkWebhook
	Usage             *handlers.Usage
	Realtime          *handlers.Realtime
	Organizations     *handlers.Organizations
	OrganizationUsage *handlers.OrganizationUsage
	Plans             *handlers.Plans
	Loops             *handlers.Loops
	Goals             *handlers.Goals
	Orchestration     *handlers.Orchestration
	// OrganizationMemberships authorizes routes that act on a user's own data
	// inside an organization they belong to but may not have active.
	OrganizationMemberships authmw.OrganizationMembership
	Diagnostics             *observability.Recorder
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
	r.Get("/health", handlers.Health)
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
		if d.Usage != nil {
			p.Get("/v1/usage", d.Usage.Get)
			p.Post("/v1/usage/events", d.Usage.Record)
		}
		if d.Realtime != nil {
			p.Post("/v1/realtime/client_secret", d.Realtime.ClientSecret)
		}
		if d.Organizations != nil {
			mountOrganizations(p, d.Organizations, d.OrganizationUsage, d.OrganizationMemberships)
		}
		if d.Plans != nil {
			mountPlans(p, d.Plans)
		}
		if d.Loops != nil {
			mountLoops(p, d.Loops)
		}
		if d.Goals != nil {
			mountGoals(p, d.Goals)
		}
		if d.Orchestration != nil {
			mountOrchestration(p, d.Orchestration)
		}
	})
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

// mountPlans registers the org-scoped cadence plan routes. Reads require an
// active member (plans.read); writes require plans.write, with per-plan
// ownership enforced inside the service. Authorization is server-owned here, not
// derived from anything the client rendered.
func mountPlans(r chi.Router, h *handlers.Plans) {
	r.Route("/v1/organizations/{organization_id}/plans", func(scoped chi.Router) {
		scoped.Use(authmw.RequireActiveOrganization)
		scoped.With(capability(organizations.CapabilityPlansRead)).Get("/", h.List)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/", h.Create)
		scoped.With(capability(organizations.CapabilityPlansRead)).Get("/{plan_id}", h.Get)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/{plan_id}/confirm", h.Confirm)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/{plan_id}/observe", h.Observe)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/{plan_id}/comments", h.AddComment)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Patch("/{plan_id}/comments/{comment_id}", h.UpdateCommentState)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/{plan_id}/ai-review-batches", h.StartAIReviewBatch)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/{plan_id}/ai-reviews/{run_id}/start", h.MarkAIReviewRunRunning)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Post("/{plan_id}/ai-reviews", h.IngestAIReview)
		scoped.With(capability(organizations.CapabilityPlansWrite)).Patch("/{plan_id}/priority", h.UpdatePriority)
	})
}

// mountLoops registers the org-scoped Loop routes.
//
// Both write routes are PUTs of complete state addressed by a client-reserved
// id, because the sender is a device republishing what it already decided. That
// makes every write idempotent, which is the only property that survives the
// retries a laptop on an unreliable network will perform. Ownership is enforced
// inside the service, not by the capability alone.
func mountLoops(r chi.Router, h *handlers.Loops) {
	r.Route("/v1/organizations/{organization_id}/loops", func(scoped chi.Router) {
		scoped.Use(authmw.RequireActiveOrganization)
		scoped.With(capability(organizations.CapabilityLoopsRead)).Get("/", h.List)
		scoped.With(capability(organizations.CapabilityLoopsRead)).Get("/{loop_id}", h.Get)
		scoped.With(capability(organizations.CapabilityLoopsWrite)).Put("/{loop_id}", h.Put)
		scoped.With(capability(organizations.CapabilityLoopsRead)).Get("/{loop_id}/runs", h.ListRuns)
		scoped.With(capability(organizations.CapabilityLoopsWrite)).Put("/{loop_id}/runs/{run_id}", h.PutRun)
	})
}

// mountGoals registers the organization-scoped team projection. Writes are
// complete device snapshots and the Goals service enforces ownership after the
// capability gate, so a teammate can never publish another person's execution.
func mountGoals(r chi.Router, h *handlers.Goals) {
	r.Route("/v1/organizations/{organization_id}/goals", func(scoped chi.Router) {
		scoped.Use(authmw.RequireActiveOrganization)
		scoped.With(capability(organizations.CapabilityGoalsRead)).Get("/", h.List)
		scoped.With(capability(organizations.CapabilityGoalsRead)).Get("/{goal_id}", h.Get)
		scoped.With(capability(organizations.CapabilityGoalsWrite)).Put("/{goal_id}", h.Put)
		scoped.With(capability(organizations.CapabilityGoalsRead)).Get("/{goal_id}/runs", h.ListRuns)
		scoped.With(capability(organizations.CapabilityGoalsWrite)).Put("/{goal_id}/runs/{run_id}", h.PutRun)
	})
}

func capability(required organizations.Capability) func(nethttp.Handler) nethttp.Handler {
	return authmw.RequireCapability(required)
}
