package clerkwebhooks

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/exec/api/internal/organizations"
	"github.com/exec/api/internal/users"
)

// ErrInvalidPayload marks a decodable-but-unusable event. The HTTP boundary
// answers 400 so Svix reports the delivery as failed rather than silently
// dropping a real state change.
var ErrInvalidPayload = errors.New("invalid_payload")

// Store is the transactional seam. Delivery deduplication and the mirror
// mutation must commit together: if they could not, a crash between them would
// either lose the change or let a redelivery apply it twice.
type Store interface {
	InTx(ctx context.Context, fn func(organizations.Querier) error) error
}

// Processor applies verified Clerk lifecycle events to the Postgres mirror.
type Processor struct{ store Store }

// NewProcessor builds the dispatcher over the organization repository, which
// already owns the shared pool and transaction helper.
func NewProcessor(store Store) *Processor { return &Processor{store: store} }

// Process applies one verified delivery.
//
// The whole dispatch runs inside one transaction that starts by claiming the
// Svix delivery ID. A duplicate claim commits as a no-op, which is what makes
// replay safe without any application-level bookkeeping.
func (p *Processor) Process(ctx context.Context, svixID, eventType string, data json.RawMessage) error {
	normalized := normalizeEventType(eventType)
	if !supported(normalized) {
		// Unknown events are not recorded, preserving the ability to process a
		// future redelivery once a handler exists.
		return nil
	}
	if strings.TrimSpace(svixID) == "" {
		return ErrInvalidPayload
	}
	return p.store.InTx(ctx, func(tx organizations.Querier) error {
		claimed, err := claimDelivery(ctx, tx, svixID, normalized)
		if err != nil {
			return err
		}
		if !claimed {
			return nil
		}
		return dispatch(ctx, tx, normalized, data)
	})
}

func claimDelivery(ctx context.Context, tx organizations.Querier, svixID, eventType string) (bool, error) {
	tag, err := tx.Exec(ctx, `INSERT INTO clerk_webhook_deliveries(svix_id,event_type)
		VALUES($1,$2) ON CONFLICT DO NOTHING`, svixID, eventType)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func supported(eventType string) bool {
	switch eventType {
	case EventUserCreated, EventUserUpdated, EventUserDeleted,
		EventOrganizationCreated, EventOrganizationUpdated, EventOrganizationDeleted,
		EventMembershipCreated, EventMembershipUpdated, EventMembershipDeleted,
		EventInvitationCreated, EventInvitationAccepted, EventInvitationRevoked:
		return true
	default:
		return false
	}
}

// normalizeEventType accepts both the camelCase names Clerk emits and the
// snake_case spelling used in some documentation, so a naming difference cannot
// silently drop real membership events.
func normalizeEventType(eventType string) string {
	switch strings.TrimSpace(eventType) {
	case "organization_membership.created":
		return EventMembershipCreated
	case "organization_membership.updated":
		return EventMembershipUpdated
	case "organization_membership.deleted":
		return EventMembershipDeleted
	case "organization_invitation.created":
		return EventInvitationCreated
	case "organization_invitation.accepted":
		return EventInvitationAccepted
	case "organization_invitation.revoked":
		return EventInvitationRevoked
	default:
		return strings.TrimSpace(eventType)
	}
}

func dispatch(ctx context.Context, tx organizations.Querier, eventType string, data json.RawMessage) error {
	switch eventType {
	case EventUserCreated, EventUserUpdated:
		return applyUser(ctx, tx, data)
	case EventUserDeleted:
		return applyUserDeleted(ctx, tx, data)
	case EventOrganizationCreated, EventOrganizationUpdated:
		return applyOrganization(ctx, tx, data)
	case EventOrganizationDeleted:
		return applyOrganizationDeleted(ctx, tx, data)
	case EventMembershipCreated, EventMembershipUpdated:
		return applyMembership(ctx, tx, data)
	case EventMembershipDeleted:
		return applyMembershipDeleted(ctx, tx, data)
	case EventInvitationCreated, EventInvitationAccepted, EventInvitationRevoked:
		return applyInvitation(ctx, tx, eventType, data)
	default:
		return nil
	}
}

func applyUser(ctx context.Context, tx organizations.Querier, data json.RawMessage) error {
	var payload userPayload
	if err := json.Unmarshal(data, &payload); err != nil || payload.ID == "" {
		return ErrInvalidPayload
	}
	return users.Upsert(ctx, tx, mirrorUser(payload))
}

func applyUserDeleted(ctx context.Context, tx organizations.Querier, data json.RawMessage) error {
	var payload deletedPayload
	if err := json.Unmarshal(data, &payload); err != nil || payload.ID == "" {
		return ErrInvalidPayload
	}
	return users.MarkDeleted(ctx, tx, payload.ID)
}

func applyOrganization(ctx context.Context, tx organizations.Querier, data json.RawMessage) error {
	var payload organizationPayload
	if err := json.Unmarshal(data, &payload); err != nil || !organizations.ValidOrganizationID(payload.ID) {
		return ErrInvalidPayload
	}
	organization, err := mirrorOrganization(payload)
	if err != nil {
		return err
	}
	updated := millis(payload.UpdatedAt)
	if err := ensureUserPlaceholder(ctx, tx, organization.CreatedByUserID); err != nil {
		return err
	}
	if err := organizations.UpsertOrganization(ctx, tx, organization, &updated); err != nil {
		return err
	}
	// Exec's own operation stamp is the exact link for a create, whose provider
	// resource identifier could not be known before the call was made. Without
	// it an uncertain create would stay reconciling forever.
	if operationID := payload.PrivateMetadata.ExecOperationID; operationID != "" {
		if err := organizations.SettleMutationByID(ctx, tx, operationID,
			organizations.MutationSucceeded, payload.ID, payload.ID); err != nil {
			return err
		}
	}
	// A confirmed provider resource completes any operation still reconciling.
	return organizations.SettleMutationsForProviderResource(ctx, tx, payload.ID, organizations.MutationSucceeded)
}

func applyOrganizationDeleted(ctx context.Context, tx organizations.Querier, data json.RawMessage) error {
	var payload deletedPayload
	if err := json.Unmarshal(data, &payload); err != nil || !organizations.ValidOrganizationID(payload.ID) {
		return ErrInvalidPayload
	}
	return organizations.SoftDeleteOrganization(ctx, tx, payload.ID)
}

func applyMembership(ctx context.Context, tx organizations.Querier, data json.RawMessage) error {
	var payload membershipPayload
	if err := json.Unmarshal(data, &payload); err != nil {
		return ErrInvalidPayload
	}
	if payload.Organization == nil || payload.PublicUserData == nil ||
		!organizations.ValidOrganizationID(payload.Organization.ID) ||
		!organizations.ValidUserID(payload.PublicUserData.UserID) ||
		!organizations.ValidRole(payload.Role) {
		return ErrInvalidPayload
	}
	// The mirror row must exist before a membership can reference it. Repairing
	// it here keeps a delayed organization.created event from failing this write.
	organization, err := mirrorOrganization(*payload.Organization)
	if err != nil {
		return err
	}
	updated := millis(payload.Organization.UpdatedAt)
	if err := ensureUserPlaceholder(ctx, tx, organization.CreatedByUserID); err != nil {
		return err
	}
	if err := organizations.UpsertOrganization(ctx, tx, organization, &updated); err != nil {
		return err
	}
	if err := ensureUserPlaceholder(ctx, tx, payload.PublicUserData.UserID); err != nil {
		return err
	}
	if err := organizations.UpsertMembership(ctx, tx, organizations.Membership{
		OrganizationID:    payload.Organization.ID,
		UserID:            payload.PublicUserData.UserID,
		ClerkMembershipID: payload.ID,
		Role:              organizations.Role(payload.Role),
	}); err != nil {
		return err
	}
	return organizations.SettleMutationsForProviderResource(ctx, tx, payload.ID, organizations.MutationSucceeded)
}

func applyMembershipDeleted(ctx context.Context, tx organizations.Querier, data json.RawMessage) error {
	var payload membershipPayload
	if err := json.Unmarshal(data, &payload); err != nil || payload.ID == "" {
		return ErrInvalidPayload
	}
	if payload.Organization != nil && payload.PublicUserData != nil &&
		organizations.ValidOrganizationID(payload.Organization.ID) &&
		organizations.ValidUserID(payload.PublicUserData.UserID) {
		return organizations.SoftDeleteMembership(ctx, tx,
			payload.Organization.ID, payload.PublicUserData.UserID)
	}
	return organizations.SoftDeleteMembershipByClerkID(ctx, tx, payload.ID)
}

func applyInvitation(ctx context.Context, tx organizations.Querier, eventType string, data json.RawMessage) error {
	var payload invitationPayload
	if err := json.Unmarshal(data, &payload); err != nil || payload.ID == "" ||
		!organizations.ValidOrganizationID(payload.OrganizationID) {
		return ErrInvalidPayload
	}
	email, err := organizations.NormalizeEmail(payload.EmailAddress)
	if err != nil {
		return ErrInvalidPayload
	}
	role := organizations.Role(payload.Role)
	if !organizations.ValidRole(payload.Role) {
		role = organizations.RoleMember
	}
	invitation := organizations.Invitation{
		ID: payload.ID, OrganizationID: payload.OrganizationID, Email: email, Role: role,
		Status: invitationStatusFor(eventType, payload.Status),
	}
	if payload.ExpiresAt != nil {
		expires := millis(*payload.ExpiresAt)
		invitation.ExpiresAt = &expires
	}
	// An invitation for an organization the mirror has not seen would violate
	// the foreign key, so the event is skipped rather than failing the whole
	// delivery; the organization event or bootstrap reconciliation repairs it.
	exists, err := organizationExists(ctx, tx, payload.OrganizationID)
	if err != nil || !exists {
		return err
	}
	if err := organizations.UpsertInvitation(ctx, tx, invitation); err != nil {
		return err
	}
	return organizations.SettleMutationsForProviderResource(ctx, tx, payload.ID, organizations.MutationSucceeded)
}

func invitationStatusFor(eventType, rawStatus string) organizations.InvitationStatus {
	switch eventType {
	case EventInvitationAccepted:
		return organizations.InvitationAccepted
	case EventInvitationRevoked:
		return organizations.InvitationRevoked
	}
	switch organizations.InvitationStatus(rawStatus) {
	case organizations.InvitationAccepted:
		return organizations.InvitationAccepted
	case organizations.InvitationRevoked:
		return organizations.InvitationRevoked
	case organizations.InvitationExpired:
		return organizations.InvitationExpired
	default:
		return organizations.InvitationPending
	}
}

func mirrorOrganization(payload organizationPayload) (organizations.Organization, error) {
	name, err := organizations.NormalizeName(payload.Name)
	if err != nil {
		return organizations.Organization{}, ErrInvalidPayload
	}
	createdBy := payload.CreatedBy
	if !organizations.ValidUserID(createdBy) {
		createdBy = ""
	}
	version := payload.UpdatedAt
	if version <= 0 {
		version = 1
	}
	return organizations.Organization{
		ID: payload.ID, Name: name, Slug: payload.Slug, ImageURL: payload.ImageURL,
		CreatedByUserID: createdBy, Version: version, CreatedAt: millis(payload.CreatedAt),
	}, nil
}

// ensureUserPlaceholder creates a bare FK target for a user whose own webhook
// has not arrived yet. It never writes profile data, so the authoritative user
// event still owns the profile.
func ensureUserPlaceholder(ctx context.Context, tx organizations.Querier, userID string) error {
	if userID == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `INSERT INTO users(id) VALUES($1) ON CONFLICT (id) DO NOTHING`, userID)
	return err
}

func organizationExists(ctx context.Context, tx organizations.Querier, organizationID string) (bool, error) {
	var exists bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM organizations WHERE id=$1)`, organizationID).Scan(&exists)
	return exists, err
}
