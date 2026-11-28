// Package clerkwebhooks decodes and applies verified Clerk lifecycle events.
//
// Signature verification happens at the HTTP boundary before anything here
// runs. This package owns only the minimal payload shapes Exec needs and the
// single transaction that commits delivery deduplication together with the
// mirror mutation. The raw webhook body is never stored.
package clerkwebhooks

import (
	"encoding/json"
	"strings"

	"github.com/exec/api/internal/users"
)

// Supported event types. Anything outside this set is a no-op that is
// deliberately not recorded as processed, so a future handler can still
// process a redelivery.
const (
	EventUserCreated = "user.created"
	EventUserUpdated = "user.updated"
	EventUserDeleted = "user.deleted"
)

// Envelope is the shared Clerk webhook wrapper.
type Envelope struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

// userPayload is the subset of Clerk's user payload Exec mirrors.
type userPayload struct {
	ID                    string `json:"id"`
	FirstName             string `json:"first_name"`
	LastName              string `json:"last_name"`
	Username              string `json:"username"`
	ImageURL              string `json:"image_url"`
	PrimaryEmailAddressID string `json:"primary_email_address_id"`
	EmailAddresses        []struct {
		ID           string `json:"id"`
		EmailAddress string `json:"email_address"`
		Verification *struct {
			Status string `json:"status"`
		} `json:"verification"`
	} `json:"email_addresses"`
}

// deletedPayload covers Clerk's deleted-resource shape.
type deletedPayload struct {
	ID      string `json:"id"`
	Object  string `json:"object"`
	Deleted bool   `json:"deleted"`
}

// mirrorUser maps a Clerk user payload onto Exec's user mirror. Only the
// primary address is trusted, and its verification status is carried through
// rather than assumed.
func mirrorUser(source userPayload) users.User {
	email := ""
	verified := false
	for _, candidate := range source.EmailAddresses {
		if candidate.ID == source.PrimaryEmailAddressID || (source.PrimaryEmailAddressID == "" && email == "") {
			email = strings.ToLower(strings.TrimSpace(candidate.EmailAddress))
			verified = candidate.Verification != nil && candidate.Verification.Status == "verified"
		}
	}
	displayName := strings.TrimSpace(source.FirstName + " " + source.LastName)
	if displayName == "" {
		displayName = source.Username
	}
	if displayName == "" {
		displayName = email
	}
	return users.User{
		ID: source.ID, Email: email, EmailVerified: verified, DisplayName: displayName,
		GivenName: source.FirstName, FamilyName: source.LastName, AvatarURL: source.ImageURL,
	}
}
