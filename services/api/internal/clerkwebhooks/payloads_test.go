package clerkwebhooks

import (
	"encoding/json"
	"testing"
)

func TestMirrorUserUsesPrimaryVerifiedEmail(t *testing.T) {
	t.Parallel()
	var payload userPayload
	raw := `{"id":"user_test123","first_name":"Ada","last_name":"Lovelace",
		"primary_email_address_id":"email_primary",
		"email_addresses":[
			{"id":"email_other","email_address":"other@example.com","verification":{"status":"verified"}},
			{"id":"email_primary","email_address":"Ada@Example.com","verification":{"status":"verified"}}
		]}`
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatal(err)
	}
	user := mirrorUser(payload)
	if user.Email != "ada@example.com" || !user.EmailVerified || user.DisplayName != "Ada Lovelace" {
		t.Fatalf("user mirror = %#v", user)
	}
}

func TestMirrorUserCarriesUnverifiedEmailStatus(t *testing.T) {
	t.Parallel()
	var payload userPayload
	raw := `{"id":"user_test123","username":"ada","primary_email_address_id":"email_1",
		"email_addresses":[{"id":"email_1","email_address":"ada@example.com","verification":{"status":"unverified"}}]}`
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		t.Fatal(err)
	}
	user := mirrorUser(payload)
	if user.EmailVerified {
		t.Fatal("unverified email must not be mirrored as verified")
	}
	if user.DisplayName != "ada" {
		t.Fatalf("display name = %q", user.DisplayName)
	}
}

func TestNormalizeEventTypeAcceptsBothProviderSpellings(t *testing.T) {
	t.Parallel()
	cases := map[string]string{
		"organizationMembership.created":   EventMembershipCreated,
		"organization_membership.created":  EventMembershipCreated,
		"organization_invitation.accepted": EventInvitationAccepted,
		"organizationInvitation.accepted":  EventInvitationAccepted,
		"user.created":                     EventUserCreated,
		"unknown.event":                    "unknown.event",
	}
	for input, want := range cases {
		if got := normalizeEventType(input); got != want {
			t.Fatalf("normalizeEventType(%q)=%q want %q", input, got, want)
		}
	}
	if supported("unknown.event") {
		t.Fatal("unknown events must not be treated as supported")
	}
}
