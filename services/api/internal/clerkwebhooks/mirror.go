package clerkwebhooks

import (
	"context"

	"github.com/exec/api/internal/organizations"
)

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
