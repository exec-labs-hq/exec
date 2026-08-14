package organizations

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/exec/api/internal/clerkorg"
)

// UserMirror ensures a Clerk user has a local FK target before any
// organization row can reference it. A delayed user webhook must never turn a
// cryptographically valid session into a failed organization request.
type UserMirror interface {
	EnsureUser(ctx context.Context, userID string) error
}

// Service orchestrates organization reads, cross-system mutations, and
// reconciliation. It owns no HTTP concerns and no provider types beyond the
// narrow gateway.
type Service struct {
	repo    *Repository
	gateway clerkorg.Gateway
	users   UserMirror
	logger  *slog.Logger
	now     func() time.Time
}

// NewService wires the domain service. The clock is injectable so reconciliation
// timing is testable without sleeping.
func NewService(repo *Repository, gateway clerkorg.Gateway, users UserMirror, logger *slog.Logger) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{repo: repo, gateway: gateway, users: users, logger: logger, now: time.Now}
}

// BootstrapState is the finite set of entry states the desktop can be in.
type BootstrapState string

const (
	// BootstrapReady means a valid active organization exists.
	BootstrapReady BootstrapState = "ready"
	// BootstrapOrganizationRequired means the user belongs to none.
	BootstrapOrganizationRequired BootstrapState = "organization_required"
	// BootstrapChoiceRequired means memberships exist but none is active.
	BootstrapChoiceRequired BootstrapState = "organization_choice_required"
)

// Bootstrap is the read-only entry query. It never creates an organization as a
// side effect, so closing Exec mid-setup returns to the same screen instead of
// leaving an unnamed tenant behind.
type Bootstrap struct {
	State              BootstrapState
	Active             *OrganizationSummary
	Memberships        []OrganizationSummary
	PendingInvitations []Invitation
	SuggestedName      string
}

// Bootstrap resolves the entry state for one verified user.
//
// Postgres is read first. Clerk is consulted only when the mirror cannot
// explain the signed session: no memberships at all, or a signed active
// organization the mirror has not seen yet. That keeps the steady-state path
// free of provider calls while preventing webhook lag from pushing a
// just-invited user into the first-Workspace flow.
func (s *Service) Bootstrap(ctx context.Context, userID, activeOrganizationID string) (Bootstrap, error) {
	if err := s.users.EnsureUser(ctx, userID); err != nil {
		return Bootstrap{}, err
	}
	memberships, err := s.repo.MembershipsForUser(ctx, userID)
	if err != nil {
		return Bootstrap{}, err
	}
	if s.mirrorNeedsReconciliation(memberships, activeOrganizationID) {
		if reconciled, err := s.reconcileUserMemberships(ctx, userID); err != nil {
			// Reconciliation is a repair path, not an authorization path. A
			// provider outage must not erase memberships Postgres already knows.
			s.logger.WarnContext(ctx, "organization membership reconciliation deferred",
				"user_id", userID, "reason", safeReason(err))
		} else {
			memberships = reconciled
		}
	}
	return s.bootstrapFrom(ctx, userID, activeOrganizationID, memberships)
}

func (s *Service) mirrorNeedsReconciliation(memberships []OrganizationSummary, activeOrganizationID string) bool {
	if len(memberships) == 0 {
		return true
	}
	if activeOrganizationID == "" {
		return false
	}
	for _, membership := range memberships {
		if membership.ID == activeOrganizationID {
			return false
		}
	}
	return true
}

func (s *Service) bootstrapFrom(ctx context.Context, userID, activeOrganizationID string, memberships []OrganizationSummary) (Bootstrap, error) {
	out := Bootstrap{Memberships: memberships, PendingInvitations: []Invitation{}}
	if len(memberships) == 0 {
		profile, err := s.repo.UserProfile(ctx, userID)
		if err != nil {
			return Bootstrap{}, err
		}
		out.State = BootstrapOrganizationRequired
		out.SuggestedName = SuggestWorkspaceName(profile)
		if profile.Email != "" {
			invitations, err := s.repo.PendingInvitationsForEmail(ctx, profile.Email)
			if err != nil {
				return Bootstrap{}, err
			}
			out.PendingInvitations = invitations
		}
		return out, nil
	}
	for index := range memberships {
		if memberships[index].ID == activeOrganizationID {
			out.State = BootstrapReady
			out.Active = &memberships[index]
			return out, nil
		}
	}
	out.State = BootstrapChoiceRequired
	return out, nil
}

// reconcileUserMemberships replaces the mirror's view of one user's memberships
// with exact provider state. It only touches that user's rows, so it can never
// remove another person's membership as a side effect.
func (s *Service) reconcileUserMemberships(ctx context.Context, userID string) ([]OrganizationSummary, error) {
	remote, err := s.gateway.ListUserMemberships(ctx, userID, MaxMembershipsPerUser)
	if err != nil {
		return nil, err
	}
	current := make(map[string]struct{}, len(remote.Memberships))
	err = s.repo.InTx(ctx, func(tx Querier) error {
		for _, membership := range remote.Memberships {
			if membership.Organization == nil || !ValidOrganizationID(membership.Organization.ID) ||
				!ValidRole(membership.Role) {
				continue
			}
			if err := upsertProviderOrganization(ctx, tx, *membership.Organization); err != nil {
				return err
			}
			if err := UpsertMembership(ctx, tx, Membership{
				OrganizationID:    membership.Organization.ID,
				UserID:            userID,
				ClerkMembershipID: membership.ID,
				Role:              Role(membership.Role),
			}); err != nil {
				return err
			}
			current[membership.Organization.ID] = struct{}{}
		}
		if !remote.Complete {
			// The provider listing was truncated, so "absent from this page"
			// does not mean "no longer a member". Removing rows here would
			// delete real memberships, which is far worse than a stale row that
			// a later complete listing or a signed webhook will correct.
			s.logger.WarnContext(ctx, "organization membership reconciliation was upsert-only",
				"user_id", userID, "reason", "provider_listing_truncated")
			return nil
		}
		// Memberships the provider no longer reports were removed elsewhere
		// (Dashboard break-glass, or a webhook Exec never received).
		mirrored, err := membershipOrganizationIDs(ctx, tx, userID)
		if err != nil {
			return err
		}
		for _, organizationID := range mirrored {
			if _, still := current[organizationID]; still {
				continue
			}
			if err := SoftDeleteMembership(ctx, tx, organizationID, userID); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.repo.MembershipsForUser(ctx, userID)
}

func membershipOrganizationIDs(ctx context.Context, db Querier, userID string) ([]string, error) {
	rows, err := db.Query(ctx, `SELECT organization_id FROM organization_memberships
		WHERE user_id=$1 AND deleted_at IS NULL LIMIT $2`, userID, MaxMembershipsPerUser)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0, 8)
	for rows.Next() {
		var organizationID string
		if err := rows.Scan(&organizationID); err != nil {
			return nil, err
		}
		out = append(out, organizationID)
	}
	return out, rows.Err()
}

func upsertProviderOrganization(ctx context.Context, db Querier, source clerkorg.Organization) error {
	createdBy := source.CreatedBy
	if !ValidUserID(createdBy) {
		createdBy = ""
	}
	name, err := NormalizeName(source.Name)
	if err != nil {
		// A provider name Exec would reject is still mirrored, truncated, so the
		// row exists as a foreign-key target and the UI can render something.
		name = truncateRunes(strings.TrimSpace(source.Name), MaxOrganizationNameRunes)
		if name == "" {
			name = "Workspace"
		}
	}
	updated := source.UpdatedAt
	return UpsertOrganization(ctx, db, Organization{
		ID: source.ID, Name: name, Slug: source.Slug, ImageURL: source.ImageURL,
		CreatedByUserID: createdBy, Version: providerVersion(source.UpdatedAt),
		CreatedAt: source.CreatedAt,
	}, &updated)
}

// providerVersion derives a monotonic mirror version from the provider's own
// update timestamp so an out-of-order webhook cannot regress the mirror.
func providerVersion(updatedAt time.Time) int64 {
	if updatedAt.IsZero() {
		return 1
	}
	return updatedAt.UnixMilli()
}

func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return strings.TrimSpace(string(runes[:limit]))
}

// --- mutations --------------------------------------------------------------

// MutationResult reports how a cross-system operation settled. A reconciling
// result is not a failure: the client polls the operation instead of resubmitting.
type MutationResult struct {
	OperationID string
	Status      MutationStatus
	SafeCode    string
}

// CreateOrganizationResult is returned by a successful or reconciling create.
type CreateOrganizationResult struct {
	MutationResult
	Organization *OrganizationSummary
}

// CreateOrganization creates an organization at Clerk, makes the actor its
// admin, and mirrors the result.
func (s *Service) CreateOrganization(ctx context.Context, actorUserID, rawName, idempotencyKey string) (CreateOrganizationResult, error) {
	name, err := NormalizeName(rawName)
	if err != nil {
		return CreateOrganizationResult{}, err
	}
	if !ValidIdempotencyKey(idempotencyKey) {
		return CreateOrganizationResult{}, ErrIdempotencyInvalid
	}
	if err := s.users.EnsureUser(ctx, actorUserID); err != nil {
		return CreateOrganizationResult{}, err
	}
	count, err := s.repo.CountOrganizationsCreatedBy(ctx, actorUserID)
	if err != nil {
		return CreateOrganizationResult{}, err
	}
	if count >= MaxOrganizationsPerUser {
		return CreateOrganizationResult{}, ErrLimitReached
	}

	operation, claimed, err := s.repo.ClaimMutation(ctx, Mutation{
		IdempotencyKey: idempotencyKey, ActorUserID: actorUserID,
		Kind: MutationKindCreateOrganization, RequestHash: requestHash(name),
	})
	if err != nil {
		return CreateOrganizationResult{}, err
	}
	if !claimed {
		return s.replayCreate(ctx, actorUserID, operation)
	}

	created, membership, err := s.gateway.CreateOrganization(ctx, clerkorg.CreateOrganizationInput{
		Name: name, CreatedByUserID: actorUserID, OperationID: operation.ID,
	})
	if err != nil {
		settled, failure := s.settleGatewayFailure(ctx, operation.ID, "", err)
		if errors.Is(failure, ErrMutationPending) {
			// An unknown outcome is not a failure the client can act on. It
			// receives a pollable operation instead of an error it might retry.
			return CreateOrganizationResult{MutationResult: settled}, nil
		}
		return CreateOrganizationResult{}, failure
	}

	role := Role(membership.Role)
	if !ValidRole(string(role)) {
		role = RoleAdmin
	}
	summary := OrganizationSummary{Role: role}
	err = s.repo.InTx(ctx, func(tx Querier) error {
		if err := upsertProviderOrganization(ctx, tx, created); err != nil {
			return err
		}
		if err := UpsertMembership(ctx, tx, Membership{
			OrganizationID: created.ID, UserID: actorUserID,
			ClerkMembershipID: membership.ID, Role: role,
		}); err != nil {
			return err
		}
		if err := AppendAudit(ctx, tx, AuditEvent{
			OrganizationID: created.ID, ActorUserID: actorUserID,
			Action: AuditOrganizationCreated, TargetType: "organization", TargetID: created.ID,
		}); err != nil {
			return err
		}
		return SettleMutation(ctx, tx, operation.ID, MutationSucceeded, created.ID, "", created.ID)
	})
	if err != nil {
		// The provider committed but the mirror did not. The operation stays
		// reconciling so the signed webhook or the next bootstrap repairs it,
		// and the client never resubmits a second create.
		s.markReconciling(ctx, operation.ID, created.ID)
		return CreateOrganizationResult{MutationResult: MutationResult{
			OperationID: operation.ID, Status: MutationReconciling,
		}}, nil
	}
	organization, err := s.repo.Organization(ctx, created.ID)
	if err != nil {
		return CreateOrganizationResult{}, err
	}
	summary.Organization = organization
	return CreateOrganizationResult{
		MutationResult: MutationResult{OperationID: operation.ID, Status: MutationSucceeded},
		Organization:   &summary,
	}, nil
}

// replayCreate answers a duplicate submission from durable state instead of
// calling the provider again.
func (s *Service) replayCreate(ctx context.Context, actorUserID string, operation Mutation) (CreateOrganizationResult, error) {
	if !operation.Terminal() {
		// A resubmission of an unsettled create is the other case worth
		// resolving on demand: answering from exact provider state is what lets
		// a retrying client converge instead of waiting indefinitely.
		operation = s.resolveMutation(ctx, operation)
	}
	result := CreateOrganizationResult{MutationResult: MutationResult{
		OperationID: operation.ID, Status: operation.Status, SafeCode: operation.SafeErrorCode,
	}}
	if operation.Status != MutationSucceeded || operation.ProviderResourceID == "" {
		return result, nil
	}
	summary, err := s.summaryFor(ctx, operation.ProviderResourceID, actorUserID)
	if err != nil {
		return result, nil
	}
	result.Organization = &summary
	return result, nil
}

func (s *Service) summaryFor(ctx context.Context, organizationID, userID string) (OrganizationSummary, error) {
	organization, err := s.repo.Organization(ctx, organizationID)
	if err != nil {
		return OrganizationSummary{}, err
	}
	membership, err := s.repo.Membership(ctx, organizationID, userID)
	if err != nil {
		return OrganizationSummary{}, err
	}
	return OrganizationSummary{Organization: organization, Role: membership.Role}, nil
}

// Rename applies an admin rename through Clerk and mirrors it.
func (s *Service) Rename(ctx context.Context, actorUserID, organizationID, rawName, idempotencyKey string) (Organization, MutationResult, error) {
	name, err := NormalizeName(rawName)
	if err != nil {
		return Organization{}, MutationResult{}, err
	}
	if !ValidIdempotencyKey(idempotencyKey) {
		return Organization{}, MutationResult{}, ErrIdempotencyInvalid
	}
	operation, claimed, err := s.repo.ClaimMutation(ctx, Mutation{
		IdempotencyKey: idempotencyKey, ActorUserID: actorUserID, OrganizationID: organizationID,
		Kind: MutationKindUpdateOrganization, RequestHash: requestHash(organizationID, name),
		ProviderResourceID: organizationID,
	})
	if err != nil {
		return Organization{}, MutationResult{}, err
	}
	if !claimed {
		organization, readErr := s.repo.Organization(ctx, organizationID)
		return organization, MutationResult{OperationID: operation.ID, Status: operation.Status,
			SafeCode: operation.SafeErrorCode}, readErr
	}
	if _, err := s.gateway.UpdateOrganization(ctx, organizationID, clerkorg.UpdateOrganizationInput{Name: name}); err != nil {
		settled, failure := s.settleGatewayFailure(ctx, operation.ID, organizationID, err)
		return Organization{}, settled, failure
	}
	err = s.repo.InTx(ctx, func(tx Querier) error {
		if err := RenameOrganization(ctx, tx, organizationID, name); err != nil {
			return err
		}
		if err := AppendAudit(ctx, tx, AuditEvent{
			OrganizationID: organizationID, ActorUserID: actorUserID,
			Action: AuditOrganizationUpdated, TargetType: "organization", TargetID: organizationID,
		}); err != nil {
			return err
		}
		return SettleMutation(ctx, tx, operation.ID, MutationSucceeded, organizationID, "", organizationID)
	})
	if err != nil {
		return Organization{}, MutationResult{}, err
	}
	organization, err := s.repo.Organization(ctx, organizationID)
	return organization, MutationResult{OperationID: operation.ID, Status: MutationSucceeded}, err
}

// Archive marks an organization archived. Archiving is an Exec-side product
// state; Clerk deletion is deliberately never offered to product users.
func (s *Service) Archive(ctx context.Context, actorUserID, organizationID string) (Organization, error) {
	err := s.repo.InTx(ctx, func(tx Querier) error {
		if err := ArchiveOrganization(ctx, tx, organizationID); err != nil {
			return err
		}
		return AppendAudit(ctx, tx, AuditEvent{
			OrganizationID: organizationID, ActorUserID: actorUserID,
			Action: AuditOrganizationArchived, TargetType: "organization", TargetID: organizationID,
		})
	})
	if err != nil {
		return Organization{}, err
	}
	return s.repo.Organization(ctx, organizationID)
}

// UpdateMemberRole promotes or demotes a member.
func (s *Service) UpdateMemberRole(ctx context.Context, actorUserID, organizationID, targetUserID, rawRole, idempotencyKey string) (MembershipView, MutationResult, error) {
	if !ValidRole(rawRole) {
		return MembershipView{}, MutationResult{}, ErrForbidden
	}
	if !ValidIdempotencyKey(idempotencyKey) {
		return MembershipView{}, MutationResult{}, ErrIdempotencyInvalid
	}
	role := Role(rawRole)
	operation, claimed, err := s.repo.ClaimMutation(ctx, Mutation{
		IdempotencyKey: idempotencyKey, ActorUserID: actorUserID, OrganizationID: organizationID,
		Kind: MutationKindUpdateMember, RequestHash: requestHash(organizationID, targetUserID, rawRole),
		ProviderResourceID: organizationID,
	})
	if err != nil {
		return MembershipView{}, MutationResult{}, err
	}
	if !claimed {
		return MembershipView{}, MutationResult{OperationID: operation.ID, Status: operation.Status,
			SafeCode: operation.SafeErrorCode}, nil
	}

	outcome := s.withMembershipInvariant(ctx, organizationID, targetUserID, role,
		func(tx Querier) (string, error) {
			applied, err := s.gateway.UpdateMembership(ctx, organizationID, targetUserID, rawRole)
			if err != nil {
				return "", err
			}
			if err := UpsertMembership(ctx, tx, Membership{
				OrganizationID: organizationID, UserID: targetUserID,
				ClerkMembershipID: applied.ID, Role: role,
			}); err != nil {
				return applied.ID, err
			}
			if err := AppendAudit(ctx, tx, AuditEvent{
				OrganizationID: organizationID, ActorUserID: actorUserID, Action: AuditMemberRoleChanged,
				TargetType: "user", TargetID: targetUserID, Metadata: map[string]any{"role": rawRole},
			}); err != nil {
				return applied.ID, err
			}
			return applied.ID, SettleMutation(ctx, tx, operation.ID, MutationSucceeded, applied.ID, "", organizationID)
		})
	if outcome.err != nil {
		result, failure := s.settleMembershipOutcome(ctx, operation.ID, organizationID, outcome)
		return MembershipView{}, result, failure
	}
	membership, err := s.repo.Membership(ctx, organizationID, targetUserID)
	return MembershipView{Membership: membership},
		MutationResult{OperationID: operation.ID, Status: MutationSucceeded}, err
}

// RemoveMember removes a person from an organization.
func (s *Service) RemoveMember(ctx context.Context, actorUserID, organizationID, targetUserID, idempotencyKey string) (MutationResult, error) {
	if !ValidIdempotencyKey(idempotencyKey) {
		return MutationResult{}, ErrIdempotencyInvalid
	}
	operation, claimed, err := s.repo.ClaimMutation(ctx, Mutation{
		IdempotencyKey: idempotencyKey, ActorUserID: actorUserID, OrganizationID: organizationID,
		Kind: MutationKindRemoveMember, RequestHash: requestHash(organizationID, targetUserID),
		ProviderResourceID: organizationID,
	})
	if err != nil {
		return MutationResult{}, err
	}
	if !claimed {
		return MutationResult{OperationID: operation.ID, Status: operation.Status,
			SafeCode: operation.SafeErrorCode}, nil
	}

	// Removal is a demotion for invariant purposes: it must not leave the
	// organization without an administrator.
	outcome := s.withMembershipInvariant(ctx, organizationID, targetUserID, RoleMember,
		func(tx Querier) (string, error) {
			if err := s.gateway.RemoveMembership(ctx, organizationID, targetUserID); err != nil {
				return "", err
			}
			if err := SoftDeleteMembership(ctx, tx, organizationID, targetUserID); err != nil {
				return organizationID, err
			}
			if err := AppendAudit(ctx, tx, AuditEvent{
				OrganizationID: organizationID, ActorUserID: actorUserID, Action: AuditMemberRemoved,
				TargetType: "user", TargetID: targetUserID,
			}); err != nil {
				return organizationID, err
			}
			return organizationID, SettleMutation(ctx, tx, operation.ID, MutationSucceeded, organizationID, "", organizationID)
		})
	if outcome.err != nil {
		return s.settleMembershipOutcome(ctx, operation.ID, organizationID, outcome)
	}
	return MutationResult{OperationID: operation.ID, Status: MutationSucceeded}, nil
}

// membershipOutcome distinguishes the three ways a membership change can end,
// because each demands a different durable result.
type membershipOutcome struct {
	err error
	// providerApplied is true once the provider has accepted the change. After
	// that point a database failure is a mirror problem, never a reason to tell
	// the caller the change did not happen.
	providerApplied bool
	// providerResourceID identifies the resource a signed webhook can use to
	// settle the operation if the mirror write failed.
	providerResourceID string
}

// withMembershipInvariant runs one membership change under the organization's
// advisory lock.
//
// The lock is held across the invariant check, the provider mutation, and the
// mirror write. That is deliberate: releasing it between the check and the
// mutation is exactly what lets two concurrent demotions each observe two
// admins and then remove both. Holding a pooled connection across one bounded
// provider call is the cost of a correct invariant, and it is acceptable
// because the lock is per organization, concurrent administrative changes to
// one organization are rare, and every layer is finite: the provider call is
// bounded well inside the route deadline that bounds the transaction.
func (s *Service) withMembershipInvariant(
	ctx context.Context,
	organizationID, targetUserID string,
	newRole Role,
	apply func(tx Querier) (string, error),
) membershipOutcome {
	outcome := membershipOutcome{}
	var denial error
	failure := s.repo.InOrganizationLock(ctx, organizationID, func(tx Querier) error {
		denied, err := s.guardLastAdmin(ctx, tx, organizationID, targetUserID, newRole)
		if err != nil {
			return err
		}
		if denied != nil {
			// A denial is a domain outcome, not a database failure. Returning
			// nil commits any mirror repair the guard performed while still
			// refusing the change, so the next attempt reasons about repaired
			// state instead of repeating the same provider read.
			denial = denied
			return nil
		}
		resourceID, err := apply(tx)
		if resourceID != "" {
			// A resource ID means the provider already answered, so anything
			// that fails from here on is a mirror failure, not a rejection.
			outcome.providerApplied = true
			outcome.providerResourceID = resourceID
		}
		return err
	})
	switch {
	case failure != nil:
		// A commit or infrastructure failure outranks a denial: the denial was
		// never durably observed.
		outcome.err = failure
	case denial != nil:
		outcome.err = denial
	}
	return outcome
}

// settleMembershipOutcome records the durable result of a failed membership
// change and returns the error the caller should surface.
func (s *Service) settleMembershipOutcome(ctx context.Context, operationID, organizationID string, outcome membershipOutcome) (MutationResult, error) {
	if outcome.providerApplied {
		// The provider committed and only the mirror transaction failed. The
		// change is real, so the operation reconciles against the signed
		// webhook rather than reporting a failure the caller might retry.
		s.markReconciling(ctx, operationID, outcome.providerResourceID)
		return MutationResult{OperationID: operationID, Status: MutationReconciling}, ErrMutationPending
	}
	if code := SafeCode(outcome.err); code != "" {
		_ = SettleMutationNow(ctx, s.repo, operationID, MutationFailed, "", code, organizationID)
		return MutationResult{OperationID: operationID, Status: MutationFailed, SafeCode: code}, outcome.err
	}
	if _, isGatewayError := clerkorg.AsError(outcome.err); isGatewayError {
		return s.settleGatewayFailure(ctx, operationID, organizationID, outcome.err)
	}
	// A database failure before the provider was called leaves nothing applied.
	_ = SettleMutationNow(ctx, s.repo, operationID, MutationFailed, "", "internal", organizationID)
	return MutationResult{OperationID: operationID, Status: MutationFailed}, outcome.err
}

// guardLastAdmin decides whether a membership change may proceed.
//
// It returns two distinct errors on purpose. A denial is a reviewed product
// outcome the caller reports while keeping the transaction's mirror repair; a
// failure is an infrastructure problem that must roll the transaction back.
// Collapsing them would either discard the repair or commit a partial write.
//
// It runs inside the caller's locked transaction. When the change would reduce
// the administrator count, it first repairs the mirror from exact provider
// state, because a break-glass Dashboard change could otherwise leave the
// mirror counting an administrator the provider no longer has.
func (s *Service) guardLastAdmin(ctx context.Context, tx Querier, organizationID, targetUserID string, newRole Role) (denied, failed error) {
	current, err := membership(ctx, tx, organizationID, targetUserID)
	if errors.Is(err, ErrMemberNotFound) {
		return err, nil
	}
	if err != nil {
		return nil, err
	}
	if current.Role != RoleAdmin || newRole == RoleAdmin {
		// Promotions and changes to non-administrators cannot reduce the
		// administrator count, so they skip the provider round trip entirely.
		return nil, nil
	}
	unavailable, err := s.refreshOrganizationAdmins(ctx, tx, organizationID)
	if err != nil {
		return nil, err
	}
	if unavailable != nil {
		return unavailable, nil
	}
	admins, err := CountActiveAdmins(ctx, tx, organizationID)
	if err != nil {
		return nil, err
	}
	if admins <= 1 {
		return ErrLastAdminRequired, nil
	}
	return nil, nil
}

// invariantRefreshTimeout bounds the provider read taken while the organization
// lock is held, so the lock plus the following mutation stay inside the route
// deadline.
const invariantRefreshTimeout = 4 * time.Second

// refreshOrganizationAdmins repairs mirrored membership roles from exact
// provider state before a last-admin decision.
//
// A provider failure denies the change rather than failing the transaction.
// Denying is the safe direction: refusing a demotion is recoverable, while
// allowing one on unverifiable state can strand an organization with no
// administrator.
func (s *Service) refreshOrganizationAdmins(ctx context.Context, tx Querier, organizationID string) (denied, failed error) {
	readCtx, cancel := context.WithTimeout(ctx, invariantRefreshTimeout)
	defer cancel()
	page, err := s.gateway.ListOrganizationMemberships(readCtx, organizationID, MaxMembersForInvariantCheck)
	if err != nil {
		s.logger.WarnContext(ctx, "last-admin invariant could not refresh provider state",
			"organization_id", organizationID, "reason", safeReason(err))
		return ErrCloudUnavailable, nil
	}
	present := make(map[string]struct{}, len(page.Memberships))
	for _, remote := range page.Memberships {
		if !ValidUserID(remote.UserID) || !ValidRole(remote.Role) {
			continue
		}
		if err := s.users.EnsureUser(ctx, remote.UserID); err != nil {
			return nil, err
		}
		if err := UpsertMembership(ctx, tx, Membership{
			OrganizationID: organizationID, UserID: remote.UserID,
			ClerkMembershipID: remote.ID, Role: Role(remote.Role),
		}); err != nil {
			return nil, err
		}
		present[remote.UserID] = struct{}{}
	}
	if !page.Complete {
		// A truncated listing cannot prove anyone left. Skipping removals can
		// only overcount administrators, which at worst denies a legitimate
		// demotion; acting on it could delete real memberships.
		return nil, nil
	}
	mirrored, err := activeMemberUserIDs(ctx, tx, organizationID)
	if err != nil {
		return nil, err
	}
	for _, userID := range mirrored {
		if _, still := present[userID]; still {
			continue
		}
		if err := SoftDeleteMembership(ctx, tx, organizationID, userID); err != nil {
			return nil, err
		}
	}
	return nil, nil
}

// activeMemberUserIDs lists mirrored members for reconciliation. It is bounded
// by the same limit used for the provider listing.
func activeMemberUserIDs(ctx context.Context, db Querier, organizationID string) ([]string, error) {
	rows, err := db.Query(ctx, `SELECT user_id FROM organization_memberships
		WHERE organization_id=$1 AND deleted_at IS NULL LIMIT $2`,
		organizationID, MaxMembersForInvariantCheck)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0, 8)
	for rows.Next() {
		var userID string
		if err := rows.Scan(&userID); err != nil {
			return nil, err
		}
		out = append(out, userID)
	}
	return out, rows.Err()
}

// InvitationResult is one per-email outcome. Returning per-email results stops
// a single duplicate address from hiding other successful invitations.
type InvitationResult struct {
	Email      string
	Status     string
	SafeCode   string
	Invitation *Invitation
}

// Invite creates one invitation per normalized address.
func (s *Service) Invite(ctx context.Context, actorUserID, organizationID string, rawEmails []string, rawRole, idempotencyKey string) ([]InvitationResult, MutationResult, error) {
	if !ValidRole(rawRole) {
		return nil, MutationResult{}, ErrInvitationInvalid
	}
	emails, err := NormalizeEmails(rawEmails)
	if err != nil {
		return nil, MutationResult{}, err
	}
	if !ValidIdempotencyKey(idempotencyKey) {
		return nil, MutationResult{}, ErrIdempotencyInvalid
	}
	operation, claimed, err := s.repo.ClaimMutation(ctx, Mutation{
		IdempotencyKey: idempotencyKey, ActorUserID: actorUserID, OrganizationID: organizationID,
		Kind: MutationKindCreateInvitations, RequestHash: requestHash(append([]string{organizationID, rawRole}, emails...)...),
		ProviderResourceID: organizationID,
	})
	if err != nil {
		return nil, MutationResult{}, err
	}
	if !claimed {
		// A resubmitted invitation batch reports its durable state rather than
		// sending a second set of emails.
		return nil, MutationResult{OperationID: operation.ID, Status: operation.Status,
			SafeCode: operation.SafeErrorCode}, ErrMutationInFlight
	}

	results := make([]InvitationResult, 0, len(emails))
	anyUncertain := false
	for _, email := range emails {
		result := s.inviteOne(ctx, actorUserID, organizationID, email, rawRole)
		if result.SafeCode == clerkorg.CodeUnavailable {
			anyUncertain = true
		}
		results = append(results, result)
	}
	status := MutationSucceeded
	if anyUncertain {
		status = MutationReconciling
	}
	_ = SettleMutationNow(ctx, s.repo, operation.ID, status, "", "", organizationID)
	return results, MutationResult{OperationID: operation.ID, Status: status}, nil
}

func (s *Service) inviteOne(ctx context.Context, actorUserID, organizationID, email, role string) InvitationResult {
	pending, err := s.repo.PendingInvitationExists(ctx, organizationID, email)
	if err != nil {
		return InvitationResult{Email: email, Status: "failed", SafeCode: ErrCloudUnavailable.Error()}
	}
	if pending {
		return InvitationResult{Email: email, Status: "failed", SafeCode: ErrInvitationPending.Error()}
	}
	created, err := s.gateway.CreateInvitation(ctx, clerkorg.CreateInvitationInput{
		OrganizationID: organizationID, Email: email, Role: role, InviterUserID: actorUserID,
	})
	if err != nil {
		gatewayError, _ := clerkorg.AsError(err)
		code := ErrCloudUnavailable.Error()
		if gatewayError != nil && !gatewayError.Uncertain() {
			code = ErrInvitationInvalid.Error()
		}
		return InvitationResult{Email: email, Status: "failed", SafeCode: code}
	}
	invitation := Invitation{
		ID: created.ID, OrganizationID: organizationID, Email: email, Role: Role(role),
		Status: invitationStatus(created.Status), InviterUserID: actorUserID, ExpiresAt: created.ExpiresAt,
	}
	err = s.repo.InTx(ctx, func(tx Querier) error {
		if err := UpsertInvitation(ctx, tx, invitation); err != nil {
			return err
		}
		return AppendAudit(ctx, tx, AuditEvent{
			OrganizationID: organizationID, ActorUserID: actorUserID, Action: AuditInvitationCreated,
			TargetType: "invitation", TargetID: created.ID, Metadata: map[string]any{"role": role},
		})
	})
	if err != nil {
		// The invitation was sent; only the mirror is behind. The signed webhook
		// repairs it, so this reports success rather than inviting again.
		s.logger.WarnContext(ctx, "invitation mirror deferred",
			"organization_id", organizationID, "reason", safeReason(err))
	}
	return InvitationResult{Email: email, Status: "sent", Invitation: &invitation}
}

// RevokeInvitation withdraws a pending invitation.
func (s *Service) RevokeInvitation(ctx context.Context, actorUserID, organizationID, invitationID, idempotencyKey string) (MutationResult, error) {
	if strings.TrimSpace(invitationID) == "" || len(invitationID) > 255 {
		return MutationResult{}, ErrInvitationInvalid
	}
	if !ValidIdempotencyKey(idempotencyKey) {
		return MutationResult{}, ErrIdempotencyInvalid
	}
	operation, claimed, err := s.repo.ClaimMutation(ctx, Mutation{
		IdempotencyKey: idempotencyKey, ActorUserID: actorUserID, OrganizationID: organizationID,
		Kind: MutationKindRevokeInvitation, RequestHash: requestHash(organizationID, invitationID),
		ProviderResourceID: invitationID,
	})
	if err != nil {
		return MutationResult{}, err
	}
	if !claimed {
		return MutationResult{OperationID: operation.ID, Status: operation.Status,
			SafeCode: operation.SafeErrorCode}, nil
	}
	revoked, err := s.gateway.RevokeInvitation(ctx, organizationID, invitationID, actorUserID)
	if err != nil {
		return s.settleGatewayFailure(ctx, operation.ID, organizationID, err)
	}
	err = s.repo.InTx(ctx, func(tx Querier) error {
		if err := UpsertInvitation(ctx, tx, Invitation{
			ID: invitationID, OrganizationID: organizationID, Email: revoked.Email,
			Role: Role(revoked.Role), Status: InvitationRevoked, InviterUserID: actorUserID,
		}); err != nil {
			return err
		}
		if err := AppendAudit(ctx, tx, AuditEvent{
			OrganizationID: organizationID, ActorUserID: actorUserID, Action: AuditInvitationRevoked,
			TargetType: "invitation", TargetID: invitationID,
		}); err != nil {
			return err
		}
		return SettleMutation(ctx, tx, operation.ID, MutationSucceeded, invitationID, "", organizationID)
	})
	if err != nil {
		return MutationResult{}, err
	}
	return MutationResult{OperationID: operation.ID, Status: MutationSucceeded}, nil
}

// MutationStatus reports one operation's durable state to its owner, resolving
// it against exact provider state first if it has not settled.
//
// Resolution is demand-driven rather than a background sweep. The only readers
// of an unsettled operation are the polling client and a duplicate submission,
// so resolving on read settles exactly what someone is waiting for, stays
// naturally bounded, and needs no worker to survive a process restart.
func (s *Service) MutationStatus(ctx context.Context, actorUserID, operationID string) (Mutation, error) {
	mutation, err := s.repo.Mutation(ctx, actorUserID, operationID)
	if err != nil || mutation.Terminal() {
		return mutation, err
	}
	return s.resolveMutation(ctx, mutation), nil
}

// resolveGracePeriod is how long an unsettled operation is left alone before
// absence of a provider resource is treated as proof it never took effect.
// It absorbs provider read-after-write lag.
const resolveGracePeriod = 5 * time.Second

// resolveMutation settles an unsettled operation against exact provider state.
//
// It never repeats the original request. It only observes what the provider
// actually holds, which is the difference between reconciliation and the blind
// retry that would create a duplicate organization.
//
// An operation it cannot resolve is returned unchanged, so an unreachable
// provider leaves the operation pending rather than reporting a false outcome.
func (s *Service) resolveMutation(ctx context.Context, mutation Mutation) Mutation {
	if mutation.Kind != MutationKindCreateOrganization {
		// Every other kind targets a resource that already existed, and its
		// effect is idempotent, so a stuck operation cannot cause a duplicate.
		// It settles when the signed webhook confirms the resource.
		return mutation
	}
	if s.now().Sub(mutation.CreatedAt) < resolveGracePeriod {
		return mutation
	}
	page, err := s.gateway.ListUserMemberships(ctx, mutation.ActorUserID, MaxMembershipsPerUser)
	if err != nil {
		s.logger.WarnContext(ctx, "organization mutation could not be resolved",
			"operation_id", mutation.ID, "reason", safeReason(err))
		return mutation
	}
	for _, membership := range page.Memberships {
		if membership.Organization == nil || membership.Organization.ExecOperationID != mutation.ID {
			continue
		}
		// The provider holds an organization stamped with this exact operation,
		// so the create did take effect. Mirror it and settle.
		if err := s.repo.InTx(ctx, func(tx Querier) error {
			if err := upsertProviderOrganization(ctx, tx, *membership.Organization); err != nil {
				return err
			}
			role := Role(membership.Role)
			if !ValidRole(string(role)) {
				role = RoleAdmin
			}
			if err := UpsertMembership(ctx, tx, Membership{
				OrganizationID: membership.Organization.ID, UserID: mutation.ActorUserID,
				ClerkMembershipID: membership.ID, Role: role,
			}); err != nil {
				return err
			}
			return SettleMutation(ctx, tx, mutation.ID, MutationSucceeded,
				membership.Organization.ID, "", membership.Organization.ID)
		}); err != nil {
			s.logger.ErrorContext(ctx, "organization mutation could not be mirrored during resolution",
				"operation_id", mutation.ID, "reason", safeReason(err))
			return mutation
		}
		mutation.Status = MutationSucceeded
		mutation.ProviderResourceID = membership.Organization.ID
		mutation.OrganizationID = membership.Organization.ID
		mutation.SafeErrorCode = ""
		return mutation
	}
	if !page.Complete {
		// Absence from a truncated listing proves nothing.
		return mutation
	}
	// The creator is always made a member of an organization they create, so a
	// complete listing without this operation's stamp proves it never took
	// effect. Settling it as failed lets the client start over safely.
	if err := SettleMutationNow(ctx, s.repo, mutation.ID, MutationFailed, "", clerkorg.CodeUnavailable, ""); err != nil {
		return mutation
	}
	mutation.Status = MutationFailed
	mutation.SafeErrorCode = clerkorg.CodeUnavailable
	return mutation
}

// Repository exposes read access for handlers that need bounded lists.
func (s *Service) Repository() *Repository { return s.repo }

// IsMember reports whether a verified user currently belongs to an
// organization.
//
// The mirror answers first. A negative mirror answer is confirmed against exact
// provider state before it is returned, because a delayed webhook must never
// produce a terminal "you are not a member" for someone who is. A provider
// failure returns an error so the caller can report "unknown" rather than
// denying.
func (s *Service) IsMember(ctx context.Context, organizationID, userID string) (bool, error) {
	if !ValidOrganizationID(organizationID) || !ValidUserID(userID) {
		return false, nil
	}
	if _, err := s.repo.Membership(ctx, organizationID, userID); err == nil {
		return true, nil
	} else if !errors.Is(err, ErrMemberNotFound) {
		return false, err
	}
	memberships, err := s.reconcileUserMemberships(ctx, userID)
	if err != nil {
		return false, err
	}
	for _, membership := range memberships {
		if membership.ID == organizationID {
			return true, nil
		}
	}
	return false, nil
}

// EnsureMirror guarantees an organization row exists before a foreign-key
// dependent write such as organization-scoped usage.
//
// The caller already holds a cryptographically verified active-organization
// claim, so the organization definitely exists at the provider; only the mirror
// may be behind. One bounded exact lookup repairs it.
func (s *Service) EnsureMirror(ctx context.Context, organizationID string) error {
	if !ValidOrganizationID(organizationID) {
		return ErrNotFound
	}
	if _, err := s.repo.Organization(ctx, organizationID); err == nil {
		return nil
	} else if !errors.Is(err, ErrNotFound) {
		return err
	}
	remote, err := s.gateway.GetOrganization(ctx, organizationID)
	if err != nil {
		return ErrCloudUnavailable
	}
	return s.repo.InTx(ctx, func(tx Querier) error {
		if remote.CreatedBy != "" && ValidUserID(remote.CreatedBy) {
			if err := s.users.EnsureUser(ctx, remote.CreatedBy); err != nil {
				return err
			}
		}
		return upsertProviderOrganization(ctx, tx, remote)
	})
}

// --- failure handling -------------------------------------------------------

// settleGatewayFailure records the durable outcome of a provider error and
// returns the error the caller should surface.
//
// A definite provider rejection fails the operation. An uncertain outcome enters
// reconciliation and reports a pending mutation so the client polls instead of
// resubmitting, which is what prevents duplicate organizations.
func (s *Service) settleGatewayFailure(ctx context.Context, operationID, organizationID string, err error) (MutationResult, error) {
	gatewayError, ok := clerkorg.AsError(err)
	code := clerkorg.CodeUnavailable
	if ok {
		code = gatewayError.Code
	}
	if !ok || gatewayError.Uncertain() {
		_ = SettleMutationNow(ctx, s.repo, operationID, MutationReconciling, "", code, organizationID)
		return MutationResult{OperationID: operationID, Status: MutationReconciling}, ErrMutationPending
	}
	_ = SettleMutationNow(ctx, s.repo, operationID, MutationFailed, "", code, organizationID)
	failed := MutationResult{OperationID: operationID, Status: MutationFailed, SafeCode: code}
	switch code {
	case clerkorg.CodeNotFound:
		return failed, ErrNotFound
	case clerkorg.CodeRateLimited:
		return failed, ErrCloudUnavailable
	default:
		return failed, ErrForbidden
	}
}

func (s *Service) markReconciling(ctx context.Context, operationID, providerResourceID string) {
	if err := SettleMutationNow(ctx, s.repo, operationID, MutationReconciling, providerResourceID, "", ""); err != nil {
		s.logger.ErrorContext(ctx, "organization mutation could not be marked reconciling",
			"operation_id", operationID, "reason", safeReason(err))
	}
}

// SettleMutationNow settles an operation outside any caller transaction.
func SettleMutationNow(ctx context.Context, repo *Repository, operationID string, status MutationStatus, providerResourceID, safeErrorCode, organizationID string) error {
	return repo.InTx(ctx, func(tx Querier) error {
		return SettleMutation(ctx, tx, operationID, status, providerResourceID, safeErrorCode, organizationID)
	})
}

// requestHash binds an idempotency key to its exact request payload so a reused
// key carrying different input is a conflict rather than a silent replay.
func requestHash(parts ...string) string {
	digest := sha256.New()
	for _, part := range parts {
		_, _ = digest.Write([]byte(part))
		_, _ = digest.Write([]byte{0})
	}
	return hex.EncodeToString(digest.Sum(nil))
}

func invitationStatus(raw string) InvitationStatus {
	switch InvitationStatus(raw) {
	case InvitationAccepted:
		return InvitationAccepted
	case InvitationRevoked:
		return InvitationRevoked
	case InvitationExpired:
		return InvitationExpired
	default:
		return InvitationPending
	}
}

// safeReason renders a bounded, non-sensitive log reason. Provider bodies,
// connection strings, and raw database errors must not reach logs through this.
func safeReason(err error) string {
	if err == nil {
		return ""
	}
	if code := SafeCode(err); code != "" {
		return code
	}
	if gatewayError, ok := clerkorg.AsError(err); ok {
		return gatewayError.Code
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "deadline_exceeded"
	}
	if errors.Is(err, context.Canceled) {
		return "canceled"
	}
	return "internal"
}
