package organizations

import (
	"errors"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// Bounded product limits. These are named server constants with one home so a
// later policy configuration point has a single seam to replace. They are not
// environment-branched.
const (
	// MaxOrganizationsPerUser bounds active user-created organizations. Exec
	// does not promise mathematically unlimited tenancy.
	MaxOrganizationsPerUser = 10
	// MaxMembershipsPerUser bounds how many organizations one person may belong
	// to for listing and reconciliation purposes.
	//
	// It is deliberately far above MaxOrganizationsPerUser because invitations
	// are not capped by the creation limit: a person can be invited to many
	// organizations they did not create. Exceeding this bound truncates a
	// listing, which callers must treat as incomplete rather than as truth.
	MaxMembershipsPerUser = 200
	// MaxMembersForInvariantCheck bounds the provider listing used to refresh
	// membership state before a last-admin decision.
	MaxMembersForInvariantCheck = 500
	// MaxOrganizationNameRunes bounds the display name in runes, not bytes, so
	// non-Latin names are not truncated unfairly.
	MaxOrganizationNameRunes = 100
	// MinOrganizationNameRunes rejects whitespace-only names.
	MinOrganizationNameRunes = 1
	// MaxInviteesPerRequest bounds one invitation request.
	MaxInviteesPerRequest = 10
	// MaxDomainsPerOrganization bounds active domain records.
	MaxDomainsPerOrganization = 10
	// DefaultPageSize and MaxPageSize bound every collection endpoint. Growing
	// tables use keyset pagination only.
	DefaultPageSize = 25
	MaxPageSize     = 100
	// MutationRetention is how long a completed idempotent operation stays
	// replayable before expiry cleanup may remove it.
	MutationRetention = 24 * time.Hour
)

// VerificationStatus is Exec's presentation of company-domain ownership. Only a
// successful ownership-grade verification may reach VerificationDomainVerified.
type VerificationStatus string

const (
	VerificationUnverified     VerificationStatus = "unverified"
	VerificationDomainVerified VerificationStatus = "domain_verified"
)

// InvitationStatus mirrors Clerk's invitation lifecycle.
type InvitationStatus string

const (
	InvitationPending  InvitationStatus = "pending"
	InvitationAccepted InvitationStatus = "accepted"
	InvitationRevoked  InvitationStatus = "revoked"
	InvitationExpired  InvitationStatus = "expired"
)

// DomainStatus mirrors a domain verification track.
type DomainStatus string

const (
	DomainUnverified DomainStatus = "unverified"
	DomainPending    DomainStatus = "pending"
	DomainVerified   DomainStatus = "verified"
	DomainFailed     DomainStatus = "failed"
)

// MutationStatus is the durable state of one cross-system operation.
type MutationStatus string

const (
	MutationPending     MutationStatus = "pending"
	MutationSucceeded   MutationStatus = "succeeded"
	MutationFailed      MutationStatus = "failed"
	MutationReconciling MutationStatus = "reconciling"
)

// Organization is the Postgres read model of a Clerk organization.
type Organization struct {
	ID                 string
	Name               string
	Slug               string
	ImageURL           string
	CreatedByUserID    string
	VerificationStatus VerificationStatus
	Version            int64
	ArchivedAt         *time.Time
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

// Membership is one person's role inside one organization.
type Membership struct {
	OrganizationID    string
	UserID            string
	ClerkMembershipID string
	Role              Role
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

// MembershipView joins a membership with the mirrored user profile for the
// member directory. Only reviewed, non-sensitive profile fields are exposed.
type MembershipView struct {
	Membership
	DisplayName string
	Email       string
	AvatarURL   string
}

// OrganizationSummary is one entry in a user's membership list.
type OrganizationSummary struct {
	Organization
	Role Role
}

// Invitation mirrors a Clerk organization invitation. No token is stored.
type Invitation struct {
	ID             string
	OrganizationID string
	Email          string
	Role           Role
	Status         InvitationStatus
	InviterUserID  string
	ExpiresAt      *time.Time
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// Domain is a company-domain record. Affiliation and ownership are separate
// tracks on purpose: a verified employee email never proves domain control.
type Domain struct {
	ID                string
	OrganizationID    string
	Domain            string
	AffiliationStatus DomainStatus
	OwnershipStatus   DomainStatus
	EnrollmentMode    string
	CreatedAt         time.Time
	UpdatedAt         time.Time
	VerifiedAt        *time.Time
}

// Mutation is the durable record of a cross-system operation.
type Mutation struct {
	ID                 string
	IdempotencyKey     string
	ActorUserID        string
	OrganizationID     string
	Kind               string
	RequestHash        string
	Status             MutationStatus
	ProviderResourceID string
	SafeErrorCode      string
	Attempts           int
	CreatedAt          time.Time
	UpdatedAt          time.Time
}

// Terminal reports whether an operation has settled and needs no further work.
func (m Mutation) Terminal() bool {
	return m.Status == MutationSucceeded || m.Status == MutationFailed
}

// AuditEvent is one allowlisted administrative record.
type AuditEvent struct {
	OrganizationID string
	ActorUserID    string
	Action         string
	TargetType     string
	TargetID       string
	Metadata       map[string]any
}

// Validation errors carry stable safe codes. Handlers map them to the shared
// HTTP error envelope; no internal cause ever crosses the boundary.
var (
	ErrNameInvalid        = errors.New("organization_name_invalid")
	ErrLimitReached       = errors.New("organization_limit_reached")
	ErrNotFound           = errors.New("organization_not_found")
	ErrForbidden          = errors.New("organization_forbidden")
	ErrLastAdminRequired  = errors.New("last_admin_required")
	ErrMemberNotFound     = errors.New("member_not_found")
	ErrInvitationInvalid  = errors.New("invitation_invalid")
	ErrInvitationPending  = errors.New("invitation_already_pending")
	ErrDomainInvalid      = errors.New("domain_invalid")
	ErrDomainClaimed      = errors.New("domain_already_claimed")
	ErrDomainLimitReached = errors.New("domain_limit_reached")
	ErrMutationConflict   = errors.New("organization_mutation_conflict")
	// ErrMutationPending means the provider outcome is unknown. The caller must
	// poll the returned operation and must never resubmit.
	ErrMutationPending = errors.New("organization_mutation_pending")
	// ErrMutationInFlight means this exact request was already submitted under
	// the same idempotency key. It is a client-side duplicate, not an unknown
	// provider outcome.
	ErrMutationInFlight   = errors.New("organization_mutation_in_flight")
	ErrIdempotencyInvalid = errors.New("idempotency_key_invalid")
	ErrCloudUnavailable   = errors.New("cloud_unavailable")
	ErrArchived           = errors.New("organization_archived")
)

var (
	organizationIDPattern = regexp.MustCompile(`^org_[A-Za-z0-9]+$`)
	userIDPattern         = regexp.MustCompile(`^user_[A-Za-z0-9]+$`)
	idempotencyPattern    = regexp.MustCompile(`^[A-Za-z0-9._:-]{8,128}$`)
	domainPattern         = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)
)

// ValidOrganizationID guards every path parameter and provider identifier
// before it is used in a query or a provider call.
func ValidOrganizationID(value string) bool {
	return len(value) <= 64 && organizationIDPattern.MatchString(value)
}

// ValidUserID guards path parameters that name a member.
func ValidUserID(value string) bool {
	return len(value) <= 64 && userIDPattern.MatchString(value)
}

// ValidIdempotencyKey bounds client-generated operation keys.
func ValidIdempotencyKey(value string) bool {
	return idempotencyPattern.MatchString(value)
}

// NormalizeName trims and collapses whitespace so " Acme  Inc " and "Acme Inc"
// are the same display name. Names are intentionally not made unique.
func NormalizeName(raw string) (string, error) {
	name := strings.Join(strings.FieldsFunc(raw, unicode.IsSpace), " ")
	if name == "" {
		return "", ErrNameInvalid
	}
	if utf8.RuneCountInString(name) < MinOrganizationNameRunes ||
		utf8.RuneCountInString(name) > MaxOrganizationNameRunes {
		return "", ErrNameInvalid
	}
	for _, character := range name {
		// Control characters would corrupt logs and UI rows.
		if unicode.IsControl(character) {
			return "", ErrNameInvalid
		}
	}
	return name, nil
}

// NormalizeEmail lowercases and validates one invitee address. Comparison and
// storage always use the normalized form.
func NormalizeEmail(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if len(trimmed) < 3 || len(trimmed) > 320 {
		return "", ErrInvitationInvalid
	}
	address, err := mail.ParseAddress(trimmed)
	if err != nil || address.Address != trimmed || strings.Count(trimmed, "@") != 1 {
		return "", ErrInvitationInvalid
	}
	return trimmed, nil
}

// NormalizeEmails validates, lowercases, and de-duplicates an invitee list
// while preserving the caller's order for a stable per-email result.
func NormalizeEmails(raw []string) ([]string, error) {
	if len(raw) == 0 || len(raw) > MaxInviteesPerRequest {
		return nil, ErrInvitationInvalid
	}
	seen := make(map[string]struct{}, len(raw))
	out := make([]string, 0, len(raw))
	for _, candidate := range raw {
		email, err := NormalizeEmail(candidate)
		if err != nil {
			return nil, err
		}
		if _, duplicate := seen[email]; duplicate {
			continue
		}
		seen[email] = struct{}{}
		out = append(out, email)
	}
	if len(out) == 0 {
		return nil, ErrInvitationInvalid
	}
	return out, nil
}

// NormalizeDomain lowercases and validates a company domain. It rejects
// schemes, ports, paths, and single-label hosts.
func NormalizeDomain(raw string) (string, error) {
	domain := strings.ToLower(strings.TrimSpace(raw))
	domain = strings.TrimSuffix(domain, ".")
	if domain == "" || len(domain) > 253 || strings.ContainsAny(domain, "/:@ \t") {
		return "", ErrDomainInvalid
	}
	if !domainPattern.MatchString(domain) {
		return "", ErrDomainInvalid
	}
	return domain, nil
}

// ClampPageSize bounds every collection query. Callers never pass an unbounded
// or client-chosen limit to the database.
func ClampPageSize(requested int) int {
	switch {
	case requested <= 0:
		return DefaultPageSize
	case requested > MaxPageSize:
		return MaxPageSize
	default:
		return requested
	}
}

// AuditAction names are fixed constants so the audit trail stays queryable.
const (
	AuditOrganizationCreated  = "organization.created"
	AuditOrganizationUpdated  = "organization.updated"
	AuditOrganizationArchived = "organization.archived"
	AuditMemberRoleChanged    = "member.role_changed"
	AuditMemberRemoved        = "member.removed"
	AuditInvitationCreated    = "invitation.created"
	AuditInvitationRevoked    = "invitation.revoked"
	AuditDomainCreated        = "domain.created"
	AuditDomainVerified       = "domain.verified"
)

// MutationKind names one class of cross-system operation. The kind participates
// in the idempotency key uniqueness so two different actions cannot collide.
const (
	MutationKindCreateOrganization  = "organization.create"
	MutationKindUpdateOrganization  = "organization.update"
	MutationKindArchiveOrganization = "organization.archive"
	MutationKindUpdateMember        = "member.update"
	MutationKindRemoveMember        = "member.remove"
	MutationKindCreateInvitations   = "invitation.create"
	MutationKindRevokeInvitation    = "invitation.revoke"
	MutationKindCreateDomain        = "domain.create"
	MutationKindVerifyDomain        = "domain.verify"
)

// SafeCode extracts the stable client-facing code from a domain error.
func SafeCode(err error) string {
	if err == nil {
		return ""
	}
	var known = []error{
		ErrNameInvalid, ErrLimitReached, ErrNotFound, ErrForbidden, ErrLastAdminRequired,
		ErrMemberNotFound, ErrInvitationInvalid, ErrInvitationPending, ErrDomainInvalid,
		ErrDomainClaimed, ErrDomainLimitReached, ErrMutationConflict, ErrMutationPending,
		ErrMutationInFlight,
		ErrIdempotencyInvalid, ErrCloudUnavailable, ErrArchived,
	}
	for _, candidate := range known {
		if errors.Is(err, candidate) {
			return candidate.Error()
		}
	}
	return ""
}

func (s VerificationStatus) String() string { return string(s) }
func (s InvitationStatus) String() string   { return string(s) }
func (s DomainStatus) String() string       { return string(s) }
func (s MutationStatus) String() string     { return string(s) }
