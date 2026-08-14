// Package clerkorg is Exec's narrow adapter over Clerk's organization Backend
// API. Handlers and services depend on this interface, never on Clerk packages
// directly, so provider details, provider errors, and provider payload shapes
// cannot leak into product code or onto the wire.
package clerkorg

import (
	"context"
	"errors"
	"time"
)

// Outcome classifies a provider call. Clerk and Postgres cannot share a
// transaction, so the difference between "definitely did not happen" and "we do
// not know" is the core reliability primitive of this feature.
type Outcome string

const (
	// OutcomeSuccess means the provider confirmed the change.
	OutcomeSuccess Outcome = "definite_success"
	// OutcomeFailure means the provider rejected the request and applied
	// nothing. Retrying with the same input would fail identically.
	OutcomeFailure Outcome = "definite_failure"
	// OutcomeUncertain means the request may or may not have been applied.
	// Callers must reconcile exact provider state and must never blindly retry.
	OutcomeUncertain Outcome = "uncertain"
)

// Error is the only error type this package returns. It carries a safe code and
// a classification; it never carries a provider body, URL, or status text.
type Error struct {
	Outcome    Outcome
	Code       string
	RetryAfter time.Duration
}

func (e *Error) Error() string { return e.Code }

// Uncertain reports whether the caller must reconcile rather than retry.
func (e *Error) Uncertain() bool { return e != nil && e.Outcome == OutcomeUncertain }

// AsError extracts a gateway error from any error chain.
func AsError(err error) (*Error, bool) {
	var gatewayError *Error
	ok := errors.As(err, &gatewayError)
	return gatewayError, ok
}

// IsUncertain is the predicate services use to decide between failing an
// operation and moving it into reconciliation.
func IsUncertain(err error) bool {
	gatewayError, ok := AsError(err)
	return ok && gatewayError.Uncertain()
}

// Safe provider-facing error codes. These are stable product codes, not Clerk
// codes, so a provider change cannot alter Exec's client contract.
const (
	CodeUnavailable    = "cloud_unavailable"
	CodeRejected       = "provider_rejected"
	CodeNotFound       = "provider_not_found"
	CodeConflict       = "provider_conflict"
	CodeRateLimited    = "provider_rate_limited"
	CodeUnauthorized   = "provider_unauthorized"
	CodeNotImplemented = "provider_not_implemented"
)

// Organization is the provider view of an organization.
type Organization struct {
	ID        string
	Name      string
	Slug      string
	ImageURL  string
	CreatedBy string
	CreatedAt time.Time
	UpdatedAt time.Time
	// ExecOperationID is Exec's own operation stamp, read back from provider
	// private metadata. It is the exact link that lets an uncertain create be
	// resolved to the resource it produced instead of guessed at by name.
	// No other provider metadata crosses this boundary.
	ExecOperationID string
}

// Membership is the provider view of one person's membership.
type Membership struct {
	ID             string
	OrganizationID string
	UserID         string
	Role           string
	CreatedAt      time.Time
	UpdatedAt      time.Time
	// Organization is populated when the membership was listed for a user.
	Organization *Organization
}

// Invitation is the provider view of an invitation. Exec deliberately does not
// carry the invitation URL or token beyond this boundary.
type Invitation struct {
	ID             string
	OrganizationID string
	Email          string
	Role           string
	Status         string
	ExpiresAt      *time.Time
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// CreateOrganizationInput creates an organization owned by the actor.
type CreateOrganizationInput struct {
	Name string
	// CreatedByUserID makes the actor the organization's first admin at the
	// provider, which is what the last-admin invariant later depends on.
	CreatedByUserID string
	// OperationID is recorded in provider private metadata when supported so an
	// uncertain create can be reconciled to an exact resource instead of
	// guessed at by name.
	OperationID string
}

// UpdateOrganizationInput applies a rename.
type UpdateOrganizationInput struct{ Name string }

// CreateInvitationInput invites exactly one address. Batch semantics are owned
// by the service so one existing invitation cannot hide other successes.
type CreateInvitationInput struct {
	OrganizationID string
	Email          string
	Role           string
	InviterUserID  string
}

// MembershipPage is a bounded provider listing.
//
// Complete is the field that matters: reconciliation may only remove mirrored
// rows the provider did not report when it saw the *whole* list. Treating a
// truncated page as complete truth would delete real memberships, so an
// incomplete page is upsert-only.
type MembershipPage struct {
	Memberships []Membership
	Complete    bool
}

// Gateway is the finite set of provider calls Exec is allowed to make.
type Gateway interface {
	CreateOrganization(ctx context.Context, input CreateOrganizationInput) (Organization, Membership, error)
	GetOrganization(ctx context.Context, organizationID string) (Organization, error)
	UpdateOrganization(ctx context.Context, organizationID string, input UpdateOrganizationInput) (Organization, error)

	ListOrganizationMemberships(ctx context.Context, organizationID string, limit int) (MembershipPage, error)
	ListUserMemberships(ctx context.Context, userID string, limit int) (MembershipPage, error)
	UpdateMembership(ctx context.Context, organizationID, userID, role string) (Membership, error)
	RemoveMembership(ctx context.Context, organizationID, userID string) error

	CreateInvitation(ctx context.Context, input CreateInvitationInput) (Invitation, error)
	GetInvitation(ctx context.Context, organizationID, invitationID string) (Invitation, error)
	RevokeInvitation(ctx context.Context, organizationID, invitationID, actorUserID string) (Invitation, error)
}
