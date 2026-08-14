// Package http builds the Exec API HTTP surface.
package http

import (
	nethttp "net/http"

	"github.com/exec/api/internal/http/handlers"
	authmw "github.com/exec/api/internal/http/middleware"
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
	// OrganizationMemberships authorizes routes that act on a user's own data
	// inside an organization they belong to but may not have active.
	OrganizationMemberships authmw.OrganizationMembership
}

func NewRouter(o ...Dependencies) nethttp.Handler {
	r := chi.NewRouter()
	r.Use(requestID)
	r.Use(recoverPanics)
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
	})
	return r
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
