package organizations

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalizeNameCollapsesWhitespaceAndBoundsRunes(t *testing.T) {
	got, err := NormalizeName("  Acme   Inc  ")
	if err != nil || got != "Acme Inc" {
		t.Fatalf("got %q err=%v", got, err)
	}
	if _, err := NormalizeName(strings.Repeat("é", MaxOrganizationNameRunes)); err != nil {
		t.Fatalf("rune-length names must be accepted: %v", err)
	}
	for _, invalid := range []string{"", "   ", "\t\n", strings.Repeat("a", MaxOrganizationNameRunes+1), "Acme\u0007"} {
		if _, err := NormalizeName(invalid); !errors.Is(err, ErrNameInvalid) {
			t.Fatalf("name %q must be rejected, got %v", invalid, err)
		}
	}
}

func TestNormalizeEmailsLowercasesAndDeduplicatesPreservingOrder(t *testing.T) {
	got, err := NormalizeEmails([]string{" One@Example.com ", "two@example.com", "ONE@example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "one@example.com" || got[1] != "two@example.com" {
		t.Fatalf("got %v", got)
	}
}

func TestNormalizeEmailsRejectsUnsafeAndOversizedInput(t *testing.T) {
	oversized := make([]string, MaxInviteesPerRequest+1)
	for i := range oversized {
		oversized[i] = "person@example.com"
	}
	for _, invalid := range [][]string{nil, {}, {"not-an-email"}, {"Name <person@example.com>"}, {"a@b@c.com"}, oversized} {
		if _, err := NormalizeEmails(invalid); !errors.Is(err, ErrInvitationInvalid) {
			t.Fatalf("input %v must be rejected, got %v", invalid, err)
		}
	}
}

func TestNormalizeDomainRejectsSchemesPortsAndSingleLabels(t *testing.T) {
	got, err := NormalizeDomain(" Acme.CO.uk. ")
	if err != nil || got != "acme.co.uk" {
		t.Fatalf("got %q err=%v", got, err)
	}
	for _, invalid := range []string{"", "localhost", "https://acme.com", "acme.com:443", "acme.com/path", "acme..com", "-acme.com"} {
		if _, err := NormalizeDomain(invalid); !errors.Is(err, ErrDomainInvalid) {
			t.Fatalf("domain %q must be rejected, got %v", invalid, err)
		}
	}
}

func TestIdentifierGuardsRejectInjectionShapedValues(t *testing.T) {
	if !ValidOrganizationID("org_2abcXYZ") || ValidOrganizationID("org_") || ValidOrganizationID("user_1") ||
		ValidOrganizationID("org_1; DROP TABLE users") {
		t.Fatal("organization id guard is incorrect")
	}
	if !ValidUserID("user_2abcXYZ") || ValidUserID("user_") || ValidUserID("org_1") {
		t.Fatal("user id guard is incorrect")
	}
	if ValidIdempotencyKey("short") || !ValidIdempotencyKey("11111111-2222-3333-4444-555555555555") {
		t.Fatal("idempotency key guard is incorrect")
	}
}

func TestClampPageSizeAlwaysBoundsDatabaseWork(t *testing.T) {
	cases := map[int]int{0: DefaultPageSize, -5: DefaultPageSize, 10: 10, MaxPageSize + 1: MaxPageSize, 1 << 30: MaxPageSize}
	for requested, want := range cases {
		if got := ClampPageSize(requested); got != want {
			t.Fatalf("ClampPageSize(%d)=%d want %d", requested, got, want)
		}
	}
}

func TestSafeCodeOnlyExposesReviewedCodes(t *testing.T) {
	if got := SafeCode(ErrLastAdminRequired); got != "last_admin_required" {
		t.Fatalf("got %q", got)
	}
	if got := SafeCode(errors.New("pgx: connection refused to 10.0.0.1")); got != "" {
		t.Fatalf("internal cause leaked as %q", got)
	}
}
