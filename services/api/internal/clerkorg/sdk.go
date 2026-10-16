package clerkorg

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/clerk/clerk-sdk-go/v2"
	"github.com/clerk/clerk-sdk-go/v2/organization"
	"github.com/clerk/clerk-sdk-go/v2/organizationinvitation"
	"github.com/clerk/clerk-sdk-go/v2/organizationmembership"
	"github.com/clerk/clerk-sdk-go/v2/user"
)

// CallTimeout bounds one provider call. It is deliberately shorter than the Go
// route deadline so an unresponsive provider surfaces as a reconcilable Exec
// outcome rather than a truncated HTTP response.
const CallTimeout = 8 * time.Second

// providerPageSize is the per-request page size for bounded listings. Exec
// pages through the provider rather than asking for one large page, so a large
// organization cannot produce an oversized response or an unbounded scan.
const providerPageSize = 100

// SDKGateway is the production Gateway backed by the official Clerk Go SDK.
// It holds no request state and is safe for concurrent use.
type SDKGateway struct {
	organizations *organization.Client
	memberships   *organizationmembership.Client
	invitations   *organizationinvitation.Client
	users         *user.Client
}

// NewSDKGateway builds the gateway from the process Clerk configuration.
// clerk.SetKey must already have been called by main.
func NewSDKGateway(secretKey string, httpClient *http.Client) *SDKGateway {
	config := &clerk.ClientConfig{}
	config.Key = clerk.String(secretKey)
	if httpClient != nil {
		config.HTTPClient = httpClient
	}
	return &SDKGateway{
		organizations: organization.NewClient(config),
		memberships:   organizationmembership.NewClient(config),
		invitations:   organizationinvitation.NewClient(config),
		users:         user.NewClient(config),
	}
}

var _ Gateway = (*SDKGateway)(nil)

func (g *SDKGateway) CreateOrganization(ctx context.Context, input CreateOrganizationInput) (Organization, Membership, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()

	params := &organization.CreateParams{
		Name:      clerk.String(input.Name),
		CreatedBy: clerk.String(input.CreatedByUserID),
	}
	if metadata, err := operationMetadata(input.OperationID); err == nil && metadata != nil {
		params.PrivateMetadata = metadata
	}
	created, err := g.organizations.Create(ctx, params)
	if err != nil {
		return Organization{}, Membership{}, classify(err)
	}
	// Clerk makes CreatedBy the organization's admin. The membership is fetched
	// rather than assumed so Postgres mirrors the exact provider role.
	membership, err := g.membershipFor(ctx, created.ID, input.CreatedByUserID)
	if err != nil {
		return convertOrganization(created), Membership{}, err
	}
	return convertOrganization(created), membership, nil
}

func (g *SDKGateway) GetOrganization(ctx context.Context, organizationID string) (Organization, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	found, err := g.organizations.Get(ctx, organizationID)
	if err != nil {
		return Organization{}, classify(err)
	}
	return convertOrganization(found), nil
}

func (g *SDKGateway) UpdateOrganization(ctx context.Context, organizationID string, input UpdateOrganizationInput) (Organization, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	updated, err := g.organizations.Update(ctx, organizationID, &organization.UpdateParams{
		Name: clerk.String(input.Name),
	})
	if err != nil {
		return Organization{}, classify(err)
	}
	return convertOrganization(updated), nil
}

func (g *SDKGateway) ListOrganizationMemberships(ctx context.Context, organizationID string, limit int) (MembershipPage, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	return collectPages(boundedLimit(limit), func(offset, size int) ([]Membership, error) {
		params := &organizationmembership.ListParams{OrganizationID: organizationID}
		params.Limit = clerk.Int64(int64(size))
		params.Offset = clerk.Int64(int64(offset))
		list, err := g.memberships.List(ctx, params)
		if err != nil {
			return nil, classify(err)
		}
		out := make([]Membership, 0, len(list.OrganizationMemberships))
		for _, item := range list.OrganizationMemberships {
			out = append(out, convertMembership(item, organizationID))
		}
		return out, nil
	})
}

func (g *SDKGateway) ListUserMemberships(ctx context.Context, userID string, limit int) (MembershipPage, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	return collectPages(boundedLimit(limit), func(offset, size int) ([]Membership, error) {
		params := &user.ListOrganizationMembershipsParams{}
		params.Limit = clerk.Int64(int64(size))
		params.Offset = clerk.Int64(int64(offset))
		list, err := g.users.ListOrganizationMemberships(ctx, userID, params)
		if err != nil {
			return nil, classify(err)
		}
		out := make([]Membership, 0, len(list.OrganizationMemberships))
		for _, item := range list.OrganizationMemberships {
			membership := convertMembership(item, "")
			// A membership listed for a user carries no public user data, so
			// the subject is the requested user by construction.
			membership.UserID = userID
			out = append(out, membership)
		}
		return out, nil
	})
}

// collectPages walks a provider listing up to limit entries.
//
// Completeness is decided by observing a short page, which is the only signal
// that proves the caller saw everything. Reaching the limit with a full page
// means the listing was truncated, and the result is explicitly incomplete so
// no caller can mistake it for provider truth.
func collectPages(limit int, fetch func(offset, size int) ([]Membership, error)) (MembershipPage, error) {
	out := make([]Membership, 0, min(limit, providerPageSize))
	for len(out) < limit {
		size := min(providerPageSize, limit-len(out))
		page, err := fetch(len(out), size)
		if err != nil {
			return MembershipPage{}, err
		}
		out = append(out, page...)
		if len(page) < size {
			return MembershipPage{Memberships: out, Complete: true}, nil
		}
	}
	return MembershipPage{Memberships: out, Complete: false}, nil
}

func (g *SDKGateway) UpdateMembership(ctx context.Context, organizationID, userID, role string) (Membership, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	updated, err := g.memberships.Update(ctx, &organizationmembership.UpdateParams{
		OrganizationID: organizationID, UserID: userID, Role: clerk.String(role),
	})
	if err != nil {
		return Membership{}, classify(err)
	}
	membership := convertMembership(updated, organizationID)
	membership.UserID = userID
	return membership, nil
}

func (g *SDKGateway) RemoveMembership(ctx context.Context, organizationID, userID string) error {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	if _, err := g.memberships.Delete(ctx, &organizationmembership.DeleteParams{
		OrganizationID: organizationID, UserID: userID,
	}); err != nil {
		return classify(err)
	}
	return nil
}

func (g *SDKGateway) CreateInvitation(ctx context.Context, input CreateInvitationInput) (Invitation, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	created, err := g.invitations.Create(ctx, &organizationinvitation.CreateParams{
		OrganizationID: input.OrganizationID,
		EmailAddress:   clerk.String(input.Email),
		Role:           clerk.String(input.Role),
		InviterUserID:  clerk.String(input.InviterUserID),
	})
	if err != nil {
		return Invitation{}, classify(err)
	}
	return convertInvitation(created), nil
}

func (g *SDKGateway) GetInvitation(ctx context.Context, organizationID, invitationID string) (Invitation, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	found, err := g.invitations.Get(ctx, &organizationinvitation.GetParams{
		OrganizationID: organizationID, ID: invitationID,
	})
	if err != nil {
		return Invitation{}, classify(err)
	}
	return convertInvitation(found), nil
}

func (g *SDKGateway) RevokeInvitation(ctx context.Context, organizationID, invitationID, actorUserID string) (Invitation, error) {
	ctx, cancel := context.WithTimeout(ctx, CallTimeout)
	defer cancel()
	revoked, err := g.invitations.Revoke(ctx, &organizationinvitation.RevokeParams{
		OrganizationID: organizationID, ID: invitationID,
		RequestingUserID: clerk.String(actorUserID),
	})
	if err != nil {
		return Invitation{}, classify(err)
	}
	return convertInvitation(revoked), nil
}

// membershipFor resolves one membership by listing the organization's members.
// Clerk has no single-membership read, so the list is bounded and filtered.
func (g *SDKGateway) membershipFor(ctx context.Context, organizationID, userID string) (Membership, error) {
	params := &organizationmembership.ListParams{OrganizationID: organizationID, UserIDs: []string{userID}}
	params.Limit = clerk.Int64(1)
	list, err := g.memberships.List(ctx, params)
	if err != nil {
		return Membership{}, classify(err)
	}
	if len(list.OrganizationMemberships) > 0 {
		membership := convertMembership(list.OrganizationMemberships[0], organizationID)
		if membership.UserID == "" {
			membership.UserID = userID
		}
		return membership, nil
	}
	return Membership{}, &Error{Outcome: OutcomeUncertain, Code: CodeNotFound}
}

// --- conversion -------------------------------------------------------------

func convertOrganization(source *clerk.Organization) Organization {
	if source == nil {
		return Organization{}
	}
	image := ""
	if source.ImageURL != nil {
		image = *source.ImageURL
	}
	return Organization{
		ID: source.ID, Name: source.Name, Slug: source.Slug, ImageURL: image,
		CreatedBy: source.CreatedBy,
		CreatedAt: millis(source.CreatedAt), UpdatedAt: millis(source.UpdatedAt),
		ExecOperationID: execOperationID(source.PrivateMetadata),
	}
}

// execOperationID reads back only Exec's own operation stamp. A malformed or
// oversized metadata document yields no stamp rather than an error, because a
// missing stamp is already handled as "cannot resolve yet".
func execOperationID(metadata json.RawMessage) string {
	if len(metadata) == 0 || len(metadata) > 4096 {
		return ""
	}
	var decoded struct {
		OperationID string `json:"exec_operation_id"`
	}
	if json.Unmarshal(metadata, &decoded) != nil {
		return ""
	}
	if len(decoded.OperationID) > 64 {
		return ""
	}
	return decoded.OperationID
}

func convertMembership(source *clerk.OrganizationMembership, organizationID string) Membership {
	if source == nil {
		return Membership{}
	}
	membership := Membership{
		ID: source.ID, OrganizationID: organizationID, Role: source.Role,
		CreatedAt: millis(source.CreatedAt), UpdatedAt: millis(source.UpdatedAt),
	}
	if source.Organization != nil {
		converted := convertOrganization(source.Organization)
		membership.Organization = &converted
		if membership.OrganizationID == "" {
			membership.OrganizationID = converted.ID
		}
	}
	if source.PublicUserData != nil {
		membership.UserID = source.PublicUserData.UserID
	}
	return membership
}

func convertInvitation(source *clerk.OrganizationInvitation) Invitation {
	if source == nil {
		return Invitation{}
	}
	invitation := Invitation{
		ID: source.ID, OrganizationID: source.OrganizationID, Email: source.EmailAddress,
		Role: source.Role, Status: source.Status,
		CreatedAt: millis(source.CreatedAt), UpdatedAt: millis(source.UpdatedAt),
	}
	if source.ExpiresAt != nil {
		expires := millis(*source.ExpiresAt)
		invitation.ExpiresAt = &expires
	}
	return invitation
}

func millis(value int64) time.Time {
	if value == 0 {
		return time.Time{}
	}
	return time.UnixMilli(value).UTC()
}

func boundedLimit(limit int) int {
	switch {
	case limit <= 0:
		return 100
	case limit > 500:
		return 500
	default:
		return limit
	}
}

// operationMetadata stamps the Exec operation ID into provider private metadata
// so an uncertain create can later be matched to an exact provider resource.
func operationMetadata(operationID string) (*json.RawMessage, error) {
	if operationID == "" {
		return nil, nil
	}
	encoded, err := json.Marshal(map[string]string{"exec_operation_id": operationID})
	if err != nil {
		return nil, err
	}
	raw := json.RawMessage(encoded)
	return &raw, nil
}

// --- outcome classification -------------------------------------------------

// classify converts any provider error into Exec's safe, classified error.
//
// The distinction that matters: a 4xx response proves the provider applied
// nothing, while a timeout, a connection loss, or a 5xx leaves the outcome
// unknown. Only the former may fail an operation outright.
func classify(err error) error {
	if err == nil {
		return nil
	}
	var apiError *clerk.APIErrorResponse
	if errors.As(err, &apiError) {
		return classifyStatus(apiError)
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return &Error{Outcome: OutcomeUncertain, Code: CodeUnavailable}
	}
	// Transport failures (DNS, connection reset, TLS) may still have delivered
	// the request, so they are uncertain rather than failed.
	return &Error{Outcome: OutcomeUncertain, Code: CodeUnavailable}
}

func classifyStatus(apiError *clerk.APIErrorResponse) error {
	status := apiError.HTTPStatusCode
	if status == 0 && apiError.Response != nil {
		status = apiError.Response.StatusCode
	}
	switch {
	case status == http.StatusNotFound:
		return &Error{Outcome: OutcomeFailure, Code: CodeNotFound}
	case status == http.StatusConflict || status == http.StatusUnprocessableEntity:
		return &Error{Outcome: OutcomeFailure, Code: CodeConflict}
	case status == http.StatusTooManyRequests:
		return &Error{Outcome: OutcomeFailure, Code: CodeRateLimited, RetryAfter: retryAfter(apiError)}
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		return &Error{Outcome: OutcomeFailure, Code: CodeUnauthorized}
	case status >= 400 && status < 500:
		return &Error{Outcome: OutcomeFailure, Code: CodeRejected}
	default:
		// 5xx and unrecognized statuses may have been applied server-side.
		return &Error{Outcome: OutcomeUncertain, Code: CodeUnavailable}
	}
}

// retryAfter honours the provider's own backoff instruction.
func retryAfter(apiError *clerk.APIErrorResponse) time.Duration {
	if apiError == nil || apiError.Response == nil || apiError.Response.Header == nil {
		return 0
	}
	raw := apiError.Response.Header.Get("Retry-After")
	if raw == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(raw); err == nil && seconds >= 0 && seconds <= 3600 {
		return time.Duration(seconds) * time.Second
	}
	return 0
}
