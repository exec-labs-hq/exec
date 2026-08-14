package organizations

import (
	"strings"
	"unicode"

	"golang.org/x/net/publicsuffix"
)

// FallbackWorkspaceName is used when nothing about the profile is usable.
const FallbackWorkspaceName = "My Workspace"

// publicEmailProviders is a small, reviewed, testable list of consumer and
// disposable mail providers. It exists only to avoid suggesting "Gmail" as a
// company name. It is not a security control and is never used to grant or
// deny anything.
//
// Matching is on the registrable domain, so a subdomain such as mail.gmail.com
// is covered without listing it.
var publicEmailProviders = map[string]struct{}{
	"gmail.com":         {},
	"googlemail.com":    {},
	"outlook.com":       {},
	"hotmail.com":       {},
	"live.com":          {},
	"msn.com":           {},
	"yahoo.com":         {},
	"ymail.com":         {},
	"aol.com":           {},
	"icloud.com":        {},
	"me.com":            {},
	"mac.com":           {},
	"proton.me":         {},
	"protonmail.com":    {},
	"pm.me":             {},
	"gmx.com":           {},
	"gmx.de":            {},
	"web.de":            {},
	"zoho.com":          {},
	"yandex.com":        {},
	"yandex.ru":         {},
	"mail.com":          {},
	"mail.ru":           {},
	"fastmail.com":      {},
	"hey.com":           {},
	"qq.com":            {},
	"163.com":           {},
	"126.com":           {},
	"naver.com":         {},
	"duck.com":          {},
	"mailinator.com":    {},
	"guerrillamail.com": {},
	"10minutemail.com":  {},
	"tempmail.com":      {},
	"yopmail.com":       {},
	"trashmail.com":     {},
	"sharklasers.com":   {},
	"example.com":       {},
}

// publicEmailBrands are consumer-provider brand labels that appear across many
// country registrable domains.
var publicEmailBrands = map[string]struct{}{
	"gmail": {}, "googlemail": {}, "outlook": {}, "hotmail": {}, "live": {},
	"yahoo": {}, "ymail": {}, "aol": {}, "icloud": {}, "protonmail": {},
	"gmx": {}, "yandex": {}, "mailinator": {}, "yopmail": {},
}

// SuggestionProfile is the minimal, already-mirrored profile input. Suggestion
// never reads a provider API and never touches unrelated profile data.
type SuggestionProfile struct {
	Email         string
	EmailVerified bool
	DisplayName   string
	GivenName     string
}

// SuggestWorkspaceName derives a first-Workspace name suggestion.
//
// This is a suggestion only. It creates no domain record, no claim, and no
// verified-company marker: a verified employee email does not prove control of
// a company or its domain. Only ownership-grade domain verification can do that.
func SuggestWorkspaceName(profile SuggestionProfile) string {
	if company, ok := companyNameFromEmail(profile.Email, profile.EmailVerified); ok {
		return company
	}
	if personal, ok := personalWorkspaceName(profile); ok {
		return personal
	}
	return FallbackWorkspaceName
}

// companyNameFromEmail returns a title-cased registrable-domain label for a
// business email. An unverified email is deliberately not trusted for a
// company-shaped suggestion.
func companyNameFromEmail(email string, verified bool) (string, bool) {
	if !verified {
		return "", false
	}
	normalized, err := NormalizeEmail(email)
	if err != nil {
		return "", false
	}
	host := normalized[strings.LastIndex(normalized, "@")+1:]
	// Use a maintained public suffix list rather than splitting on dots, so
	// engineering.acme.co.uk resolves to "Acme" and not "Co".
	registrable, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil {
		return "", false
	}
	if _, public := publicEmailProviders[registrable]; public {
		return "", false
	}
	label, _, found := strings.Cut(registrable, ".")
	if !found || label == "" {
		return "", false
	}
	// Consumer providers operate many country registrable domains (yahoo.co.uk,
	// hotmail.fr). Listing every one is unmaintainable, so the brand label is
	// also checked. A false negative only falls back to a personal-style
	// suggestion, which is always safe.
	if _, public := publicEmailBrands[label]; public {
		return "", false
	}
	name, err := NormalizeName(titleCaseLabel(label))
	if err != nil {
		return "", false
	}
	return name, true
}

// personalWorkspaceName builds a safe possessive suggestion for public or
// unknown email domains.
func personalWorkspaceName(profile SuggestionProfile) (string, bool) {
	first := strings.TrimSpace(profile.GivenName)
	if first == "" {
		first, _, _ = strings.Cut(strings.TrimSpace(profile.DisplayName), " ")
	}
	if first == "" {
		return "", false
	}
	name, err := NormalizeName(possessive(first) + " Workspace")
	if err != nil {
		return "", false
	}
	return name, true
}

// possessive appends the correct English possessive suffix.
func possessive(name string) string {
	runes := []rune(name)
	if len(runes) > 0 && (runes[len(runes)-1] == 's' || runes[len(runes)-1] == 'S') {
		return name + "'"
	}
	return name + "'s"
}

// titleCaseLabel converts a domain label into readable display text. Hyphens
// become spaces so "acme-labs" reads as "Acme Labs".
func titleCaseLabel(label string) string {
	words := strings.FieldsFunc(label, func(r rune) bool { return r == '-' || r == '_' })
	out := make([]string, 0, len(words))
	for _, word := range words {
		runes := []rune(word)
		if len(runes) == 0 {
			continue
		}
		runes[0] = unicode.ToUpper(runes[0])
		out = append(out, string(runes))
	}
	if len(out) == 0 {
		return label
	}
	return strings.Join(out, " ")
}
