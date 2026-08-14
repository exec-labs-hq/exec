package organizations

import "testing"

func TestSuggestWorkspaceNameUsesRegistrableDomainForBusinessEmail(t *testing.T) {
	cases := map[string]string{
		"person@acme.com":               "Acme",
		"person@engineering.acme.co.uk": "Acme",
		"person@acme-labs.io":           "Acme Labs",
		"person@sub.deep.acme.dev":      "Acme",
	}
	for email, want := range cases {
		got := SuggestWorkspaceName(SuggestionProfile{Email: email, EmailVerified: true, GivenName: "Abdul"})
		if got != want {
			t.Fatalf("%s suggested %q want %q", email, got, want)
		}
	}
}

func TestSuggestWorkspaceNameFallsBackToPersonalForPublicProviders(t *testing.T) {
	for _, email := range []string{"person@gmail.com", "person@yahoo.co.uk", "person@mailinator.com", "person@proton.me"} {
		got := SuggestWorkspaceName(SuggestionProfile{Email: email, EmailVerified: true, GivenName: "Abdul"})
		if got != "Abdul's Workspace" {
			t.Fatalf("%s suggested %q", email, got)
		}
	}
}

func TestSuggestWorkspaceNameNeverTrustsAnUnverifiedEmailForACompanyName(t *testing.T) {
	got := SuggestWorkspaceName(SuggestionProfile{Email: "person@acme.com", EmailVerified: false, GivenName: "Abdul"})
	if got != "Abdul's Workspace" {
		t.Fatalf("unverified business email suggested %q", got)
	}
}

func TestSuggestWorkspaceNameHandlesMissingProfileAndPossessives(t *testing.T) {
	if got := SuggestWorkspaceName(SuggestionProfile{}); got != FallbackWorkspaceName {
		t.Fatalf("empty profile suggested %q", got)
	}
	if got := SuggestWorkspaceName(SuggestionProfile{DisplayName: "Chris Jones"}); got != "Chris' Workspace" {
		t.Fatalf("possessive suggested %q", got)
	}
	if got := SuggestWorkspaceName(SuggestionProfile{Email: "person@gmail.com", EmailVerified: true, DisplayName: "Abdul Maajith"}); got != "Abdul's Workspace" {
		t.Fatalf("display-name fallback suggested %q", got)
	}
}

func TestSuggestedNameIsAlwaysAValidOrganizationName(t *testing.T) {
	for _, profile := range []SuggestionProfile{
		{Email: "person@acme.com", EmailVerified: true},
		{Email: "person@gmail.com", EmailVerified: true, GivenName: "Abdul"},
		{},
	} {
		if _, err := NormalizeName(SuggestWorkspaceName(profile)); err != nil {
			t.Fatalf("suggestion for %#v is not a valid name: %v", profile, err)
		}
	}
}
