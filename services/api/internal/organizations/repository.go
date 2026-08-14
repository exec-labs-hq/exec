package organizations

import (
	"context"
	"errors"
	"hash/fnv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Querier is satisfied by both a pgxpool.Pool and a pgx.Tx, so every mirror
// write can run either standalone or inside a webhook's single transaction.
type Querier interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Repository is the explicit pgx persistence layer for cloud organizations.
// It contains no policy: authorization lives in policy.go and orchestration in
// service.go, so SQL stays reviewable and side-effect free.
type Repository struct{ pool *pgxpool.Pool }

// NewRepository builds a repository over the shared pool.
func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

// InTx runs fn inside one transaction and rolls back on any error or panic.
func (r *Repository) InTx(ctx context.Context, fn func(Querier) error) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// InOrganizationLock serializes membership-changing work for one organization
// by taking a transaction-scoped advisory lock derived from its ID. The
// last-admin invariant is only sound when concurrent demotions, removals, and
// departures cannot interleave between the check and the mutation.
func (r *Repository) InOrganizationLock(ctx context.Context, organizationID string, fn func(Querier) error) error {
	return r.InTx(ctx, func(tx Querier) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1, $2)`,
			organizationLockNamespace, advisoryLockKey(organizationID)); err != nil {
			return err
		}
		return fn(tx)
	})
}

// organizationLockNamespace keeps Exec's organization locks from colliding with
// any other advisory-lock user in the same database.
const organizationLockNamespace int32 = 0x4558 // "EX"

func advisoryLockKey(organizationID string) int32 {
	digest := fnv.New32a()
	_, _ = digest.Write([]byte(organizationID))
	return int32(digest.Sum32()) //nolint:gosec // deliberate wrap into the advisory-lock key space
}

// --- mirror writes ----------------------------------------------------------

// UpsertOrganization writes the organization mirror. The version guard makes a
// delayed or replayed webhook unable to overwrite a newer synchronous result.
func UpsertOrganization(ctx context.Context, db Querier, organization Organization, clerkUpdatedAt *time.Time) error {
	createdBy := nullableText(organization.CreatedByUserID)
	_, err := db.Exec(ctx, `INSERT INTO organizations
		(id,name,slug,image_url,created_by_user_id,version,clerk_created_at,clerk_updated_at,deleted_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,$8,NULL)
		ON CONFLICT (id) DO UPDATE SET
			name=EXCLUDED.name,
			slug=EXCLUDED.slug,
			image_url=EXCLUDED.image_url,
			created_by_user_id=COALESCE(organizations.created_by_user_id,EXCLUDED.created_by_user_id),
			version=EXCLUDED.version,
			clerk_updated_at=EXCLUDED.clerk_updated_at,
			deleted_at=NULL,
			updated_at=now()
		WHERE EXCLUDED.version >= organizations.version`,
		organization.ID, organization.Name, organization.Slug, organization.ImageURL,
		createdBy, organization.Version, organization.CreatedAt, clerkUpdatedAt)
	return err
}

// RenameOrganization applies an Exec-initiated rename and advances the mirror
// version so a stale webhook cannot resurrect the previous name.
func RenameOrganization(ctx context.Context, db Querier, organizationID, name string) error {
	tag, err := db.Exec(ctx, `UPDATE organizations
		SET name=$2, version=version+1, updated_at=now()
		WHERE id=$1 AND deleted_at IS NULL`, organizationID, name)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// ArchiveOrganization marks an organization archived. Exec never offers
// permanent self-service deletion, so this is a reversible operator state.
func ArchiveOrganization(ctx context.Context, db Querier, organizationID string) error {
	tag, err := db.Exec(ctx, `UPDATE organizations
		SET archived_at=COALESCE(archived_at,now()), version=version+1, updated_at=now()
		WHERE id=$1 AND deleted_at IS NULL`, organizationID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// SoftDeleteOrganization records a provider-side deletion.
func SoftDeleteOrganization(ctx context.Context, db Querier, organizationID string) error {
	_, err := db.Exec(ctx, `UPDATE organizations
		SET deleted_at=COALESCE(deleted_at,now()), updated_at=now() WHERE id=$1`, organizationID)
	return err
}

// UpsertMembership restores an existing (organization, user) pair rather than
// creating a second ambiguous active row when someone rejoins.
func UpsertMembership(ctx context.Context, db Querier, membership Membership) error {
	_, err := db.Exec(ctx, `INSERT INTO organization_memberships
		(organization_id,user_id,clerk_membership_id,role,deleted_at)
		VALUES($1,$2,$3,$4,NULL)
		ON CONFLICT (organization_id,user_id) DO UPDATE SET
			clerk_membership_id=COALESCE(EXCLUDED.clerk_membership_id,organization_memberships.clerk_membership_id),
			role=EXCLUDED.role,
			deleted_at=NULL,
			updated_at=now()`,
		membership.OrganizationID, membership.UserID,
		nullableText(membership.ClerkMembershipID), string(membership.Role))
	return err
}

// SoftDeleteMembership ends a membership without destroying its history.
func SoftDeleteMembership(ctx context.Context, db Querier, organizationID, userID string) error {
	_, err := db.Exec(ctx, `UPDATE organization_memberships
		SET deleted_at=COALESCE(deleted_at,now()), updated_at=now()
		WHERE organization_id=$1 AND user_id=$2`, organizationID, userID)
	return err
}

// SoftDeleteMembershipByClerkID handles provider events that identify a
// membership only by its Clerk ID.
func SoftDeleteMembershipByClerkID(ctx context.Context, db Querier, clerkMembershipID string) error {
	_, err := db.Exec(ctx, `UPDATE organization_memberships
		SET deleted_at=COALESCE(deleted_at,now()), updated_at=now()
		WHERE clerk_membership_id=$1`, clerkMembershipID)
	return err
}

// UpsertInvitation mirrors an invitation. No token or provider secret is ever
// stored. A terminal status is never regressed back to pending by a late event.
func UpsertInvitation(ctx context.Context, db Querier, invitation Invitation) error {
	_, err := db.Exec(ctx, `INSERT INTO organization_invitations
		(id,organization_id,email,role,status,inviter_user_id,expires_at,accepted_at,revoked_at)
		VALUES($1,$2,$3,$4,$5,$6,$7,
			CASE WHEN $5='accepted' THEN now() END,
			CASE WHEN $5='revoked' THEN now() END)
		ON CONFLICT (id) DO UPDATE SET
			status=EXCLUDED.status,
			role=EXCLUDED.role,
			expires_at=COALESCE(EXCLUDED.expires_at,organization_invitations.expires_at),
			accepted_at=COALESCE(organization_invitations.accepted_at,EXCLUDED.accepted_at),
			revoked_at=COALESCE(organization_invitations.revoked_at,EXCLUDED.revoked_at),
			updated_at=now()
		WHERE organization_invitations.status = 'pending'`,
		invitation.ID, invitation.OrganizationID, invitation.Email, string(invitation.Role),
		string(invitation.Status), nullableText(invitation.InviterUserID), invitation.ExpiresAt)
	return err
}

// UpsertDomain mirrors a company-domain record.
func UpsertDomain(ctx context.Context, db Querier, domain Domain) error {
	_, err := db.Exec(ctx, `INSERT INTO organization_domains
		(id,organization_id,domain,affiliation_status,ownership_status,enrollment_mode,verified_at,deleted_at)
		VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $5='verified' THEN now() END,NULL)
		ON CONFLICT (id) DO UPDATE SET
			affiliation_status=EXCLUDED.affiliation_status,
			ownership_status=EXCLUDED.ownership_status,
			enrollment_mode=EXCLUDED.enrollment_mode,
			verified_at=CASE WHEN EXCLUDED.ownership_status='verified'
				THEN COALESCE(organization_domains.verified_at,now()) END,
			deleted_at=NULL,
			updated_at=now()`,
		domain.ID, domain.OrganizationID, domain.Domain, string(domain.AffiliationStatus),
		string(domain.OwnershipStatus), domain.EnrollmentMode)
	if isUniqueViolation(err) {
		return ErrDomainClaimed
	}
	return err
}

// SetVerificationStatus updates Exec's presentation of company verification.
// Only ownership-grade verification may reach domain_verified, which the
// service enforces before calling this.
func SetVerificationStatus(ctx context.Context, db Querier, organizationID string, status VerificationStatus) error {
	_, err := db.Exec(ctx, `UPDATE organizations
		SET verification_status=$2, version=version+1, updated_at=now()
		WHERE id=$1 AND deleted_at IS NULL`, organizationID, string(status))
	return err
}

// AppendAudit records one allowlisted administrative event.
func AppendAudit(ctx context.Context, db Querier, event AuditEvent) error {
	metadata := event.Metadata
	if metadata == nil {
		metadata = map[string]any{}
	}
	_, err := db.Exec(ctx, `INSERT INTO organization_audit_events
		(id,organization_id,actor_user_id,action,target_type,target_id,metadata)
		VALUES($1,$2,$3,$4,$5,$6,$7)`,
		uuid.New(), event.OrganizationID, nullableText(event.ActorUserID),
		event.Action, event.TargetType, event.TargetID, metadata)
	return err
}

// --- reads ------------------------------------------------------------------

// organizationColumns and organizationColumnsAliased must stay in the same
// order as scanOrganization. They are written out explicitly rather than
// derived, because a derived alias helper silently mangled the COALESCE call.
const organizationColumns = `id,name,slug,image_url,COALESCE(created_by_user_id,''),verification_status,version,archived_at,created_at,updated_at`

const organizationColumnsAliased = `o.id,o.name,o.slug,o.image_url,COALESCE(o.created_by_user_id,''),o.verification_status,o.version,o.archived_at,o.created_at,o.updated_at`

// Organization loads one non-deleted organization.
func (r *Repository) Organization(ctx context.Context, organizationID string) (Organization, error) {
	row := r.pool.QueryRow(ctx, `SELECT `+organizationColumns+`
		FROM organizations WHERE id=$1 AND deleted_at IS NULL`, organizationID)
	organization, err := scanOrganization(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return Organization{}, ErrNotFound
	}
	return organization, err
}

// Membership loads one active membership.
func (r *Repository) Membership(ctx context.Context, organizationID, userID string) (Membership, error) {
	return membership(ctx, r.pool, organizationID, userID)
}

func membership(ctx context.Context, db Querier, organizationID, userID string) (Membership, error) {
	row := db.QueryRow(ctx, `SELECT organization_id,user_id,COALESCE(clerk_membership_id,''),role,created_at,updated_at
		FROM organization_memberships
		WHERE organization_id=$1 AND user_id=$2 AND deleted_at IS NULL`, organizationID, userID)
	var out Membership
	var role string
	if err := row.Scan(&out.OrganizationID, &out.UserID, &out.ClerkMembershipID, &role,
		&out.CreatedAt, &out.UpdatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Membership{}, ErrMemberNotFound
		}
		return Membership{}, err
	}
	out.Role = Role(role)
	return out, nil
}

// MembershipsForUser lists every active membership with its organization.
//
// The query is bounded by MaxMembershipsPerUser so it can never become an
// unbounded scan. That bound is well above the creation limit because
// invitations are not capped by it, and a person who reaches it keeps a working
// product: the switcher and chooser show a bounded list rather than failing.
func (r *Repository) MembershipsForUser(ctx context.Context, userID string) ([]OrganizationSummary, error) {
	rows, err := r.pool.Query(ctx, `SELECT `+organizationColumnsAliased+`,m.role
		FROM organization_memberships m
		JOIN organizations o ON o.id = m.organization_id
		WHERE m.user_id=$1 AND m.deleted_at IS NULL AND o.deleted_at IS NULL
		ORDER BY o.name ASC, o.id ASC
		LIMIT $2`, userID, MaxMembershipsPerUser)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]OrganizationSummary, 0, 8)
	for rows.Next() {
		var summary OrganizationSummary
		var role string
		if err := scanOrganizationInto(rows, &summary.Organization, &role); err != nil {
			return nil, err
		}
		summary.Role = Role(role)
		out = append(out, summary)
	}
	return out, rows.Err()
}

// CountOrganizationsCreatedBy bounds abusive organization creation.
func (r *Repository) CountOrganizationsCreatedBy(ctx context.Context, userID string) (int, error) {
	var count int
	err := r.pool.QueryRow(ctx, `SELECT count(*) FROM organizations
		WHERE created_by_user_id=$1 AND deleted_at IS NULL AND archived_at IS NULL`, userID).Scan(&count)
	return count, err
}

// CountActiveAdmins supports the last-admin invariant. It must be called inside
// the organization advisory lock to be meaningful.
func CountActiveAdmins(ctx context.Context, db Querier, organizationID string) (int, error) {
	var count int
	err := db.QueryRow(ctx, `SELECT count(*) FROM organization_memberships
		WHERE organization_id=$1 AND role=$2 AND deleted_at IS NULL`,
		organizationID, string(RoleAdmin)).Scan(&count)
	return count, err
}

// Members returns one bounded keyset page of the member directory. Members and
// admins may both read it; only admins see management actions.
func (r *Repository) Members(ctx context.Context, organizationID string, cursor *Cursor, limit int) (Page[MembershipView], error) {
	limit = ClampPageSize(limit)
	var (
		rows pgx.Rows
		err  error
	)
	const base = `SELECT m.organization_id,m.user_id,COALESCE(m.clerk_membership_id,''),m.role,m.created_at,m.updated_at,
			COALESCE(u.display_name,''),COALESCE(u.email,''),COALESCE(u.avatar_url,'')
		FROM organization_memberships m
		JOIN users u ON u.id = m.user_id
		WHERE m.organization_id=$1 AND m.deleted_at IS NULL`
	if cursor == nil {
		rows, err = r.pool.Query(ctx, base+` ORDER BY m.created_at DESC, m.user_id DESC LIMIT $2`,
			organizationID, limit+1)
	} else {
		rows, err = r.pool.Query(ctx, base+` AND (m.created_at,m.user_id) < ($2,$3)
			ORDER BY m.created_at DESC, m.user_id DESC LIMIT $4`,
			organizationID, cursor.CreatedAt, cursor.ID, limit+1)
	}
	if err != nil {
		return Page[MembershipView]{}, err
	}
	defer rows.Close()
	items := make([]MembershipView, 0, limit)
	for rows.Next() {
		var view MembershipView
		var role string
		if err := rows.Scan(&view.OrganizationID, &view.UserID, &view.ClerkMembershipID, &role,
			&view.CreatedAt, &view.UpdatedAt, &view.DisplayName, &view.Email, &view.AvatarURL); err != nil {
			return Page[MembershipView]{}, err
		}
		view.Role = Role(role)
		items = append(items, view)
	}
	if err := rows.Err(); err != nil {
		return Page[MembershipView]{}, err
	}
	return paginate(items, limit, func(v MembershipView) Cursor {
		return Cursor{CreatedAt: v.CreatedAt, ID: v.UserID}
	}), nil
}

// Invitations returns one bounded keyset page, optionally filtered by status.
func (r *Repository) Invitations(ctx context.Context, organizationID, status string, cursor *Cursor, limit int) (Page[Invitation], error) {
	limit = ClampPageSize(limit)
	const base = `SELECT id,organization_id,email,role,status,COALESCE(inviter_user_id,''),expires_at,created_at,updated_at
		FROM organization_invitations
		WHERE organization_id=$1 AND ($2='' OR status=$2)`
	var (
		rows pgx.Rows
		err  error
	)
	if cursor == nil {
		rows, err = r.pool.Query(ctx, base+` ORDER BY created_at DESC, id DESC LIMIT $3`,
			organizationID, status, limit+1)
	} else {
		rows, err = r.pool.Query(ctx, base+` AND (created_at,id) < ($3,$4)
			ORDER BY created_at DESC, id DESC LIMIT $5`,
			organizationID, status, cursor.CreatedAt, cursor.ID, limit+1)
	}
	if err != nil {
		return Page[Invitation]{}, err
	}
	defer rows.Close()
	items := make([]Invitation, 0, limit)
	for rows.Next() {
		var invitation Invitation
		var role, invitationStatus string
		if err := rows.Scan(&invitation.ID, &invitation.OrganizationID, &invitation.Email, &role,
			&invitationStatus, &invitation.InviterUserID, &invitation.ExpiresAt,
			&invitation.CreatedAt, &invitation.UpdatedAt); err != nil {
			return Page[Invitation]{}, err
		}
		invitation.Role = Role(role)
		invitation.Status = InvitationStatus(invitationStatus)
		items = append(items, invitation)
	}
	if err := rows.Err(); err != nil {
		return Page[Invitation]{}, err
	}
	return paginate(items, limit, func(v Invitation) Cursor {
		return Cursor{CreatedAt: v.CreatedAt, ID: v.ID}
	}), nil
}

// PendingInvitationExists prevents an admin from queuing duplicate invitations
// for one address.
func (r *Repository) PendingInvitationExists(ctx context.Context, organizationID, email string) (bool, error) {
	var exists bool
	err := r.pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM organization_invitations
		WHERE organization_id=$1 AND email=$2 AND status='pending')`, organizationID, email).Scan(&exists)
	return exists, err
}

// PendingInvitationsForEmail lists the organizations currently inviting a
// person, so first-run bootstrap can explain why they may want to wait.
func (r *Repository) PendingInvitationsForEmail(ctx context.Context, email string) ([]Invitation, error) {
	if email == "" {
		return []Invitation{}, nil
	}
	rows, err := r.pool.Query(ctx, `SELECT i.id,i.organization_id,i.email,i.role,i.status,COALESCE(i.inviter_user_id,''),
			i.expires_at,i.created_at,i.updated_at
		FROM organization_invitations i
		JOIN organizations o ON o.id = i.organization_id
		WHERE i.email=$1 AND i.status='pending' AND o.deleted_at IS NULL
		ORDER BY i.created_at DESC, i.id DESC
		LIMIT $2`, email, MaxPageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Invitation, 0, 4)
	for rows.Next() {
		var invitation Invitation
		var role, status string
		if err := rows.Scan(&invitation.ID, &invitation.OrganizationID, &invitation.Email, &role, &status,
			&invitation.InviterUserID, &invitation.ExpiresAt, &invitation.CreatedAt, &invitation.UpdatedAt); err != nil {
			return nil, err
		}
		invitation.Role = Role(role)
		invitation.Status = InvitationStatus(status)
		out = append(out, invitation)
	}
	return out, rows.Err()
}

// Domains lists active company-domain records for an organization. The count is
// bounded by MaxDomainsPerOrganization, so no cursor is required.
func (r *Repository) Domains(ctx context.Context, organizationID string) ([]Domain, error) {
	rows, err := r.pool.Query(ctx, `SELECT id,organization_id,domain,affiliation_status,ownership_status,
			enrollment_mode,created_at,updated_at,verified_at
		FROM organization_domains
		WHERE organization_id=$1 AND deleted_at IS NULL
		ORDER BY created_at DESC, id DESC
		LIMIT $2`, organizationID, MaxDomainsPerOrganization)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Domain, 0, 4)
	for rows.Next() {
		var domain Domain
		var affiliation, ownership string
		if err := rows.Scan(&domain.ID, &domain.OrganizationID, &domain.Domain, &affiliation, &ownership,
			&domain.EnrollmentMode, &domain.CreatedAt, &domain.UpdatedAt, &domain.VerifiedAt); err != nil {
			return nil, err
		}
		domain.AffiliationStatus = DomainStatus(affiliation)
		domain.OwnershipStatus = DomainStatus(ownership)
		out = append(out, domain)
	}
	return out, rows.Err()
}

// CountActiveDomains bounds domain records per organization.
func (r *Repository) CountActiveDomains(ctx context.Context, organizationID string) (int, error) {
	var count int
	err := r.pool.QueryRow(ctx, `SELECT count(*) FROM organization_domains
		WHERE organization_id=$1 AND deleted_at IS NULL`, organizationID).Scan(&count)
	return count, err
}

// UserProfile returns the mirrored profile fields used for name suggestion.
func (r *Repository) UserProfile(ctx context.Context, userID string) (SuggestionProfile, error) {
	var profile SuggestionProfile
	err := r.pool.QueryRow(ctx, `SELECT COALESCE(email,''),email_verified,COALESCE(display_name,''),COALESCE(given_name,'')
		FROM users WHERE id=$1`, userID).
		Scan(&profile.Email, &profile.EmailVerified, &profile.DisplayName, &profile.GivenName)
	if errors.Is(err, pgx.ErrNoRows) {
		return SuggestionProfile{}, nil
	}
	return profile, err
}

// --- mutation operations ----------------------------------------------------

// ClaimMutation inserts a new operation or returns the existing one for the
// same idempotency key. A duplicate key carrying a different request payload is
// a client bug and is rejected instead of silently replaying another result.
func (r *Repository) ClaimMutation(ctx context.Context, mutation Mutation) (Mutation, bool, error) {
	id := uuid.New()
	// A provider resource that is already known is recorded up front, so a
	// signed webhook can settle the operation even if the request never gets a
	// response. Only operations that create a resource start without one.
	row := r.pool.QueryRow(ctx, `INSERT INTO organization_mutations
		(id,idempotency_key,actor_user_id,organization_id,kind,request_hash,status,provider_resource_id,attempts,expires_at)
		VALUES($1,$2,$3,$4,$5,$6,'pending',$8,1,now()+make_interval(secs => $7))
		ON CONFLICT (actor_user_id,kind,idempotency_key) DO UPDATE
			SET updated_at=organization_mutations.updated_at
		RETURNING id,idempotency_key,actor_user_id,COALESCE(organization_id,''),kind,request_hash,status,
			COALESCE(provider_resource_id,''),COALESCE(safe_error_code,''),attempts,created_at,updated_at`,
		id, mutation.IdempotencyKey, mutation.ActorUserID, nullableText(mutation.OrganizationID),
		mutation.Kind, mutation.RequestHash, MutationRetention.Seconds(),
		nullableText(mutation.ProviderResourceID))
	existing, err := scanMutation(row)
	if err != nil {
		return Mutation{}, false, err
	}
	if existing.RequestHash != mutation.RequestHash {
		return Mutation{}, false, ErrMutationConflict
	}
	return existing, existing.ID == id.String(), nil
}

// Mutation loads one operation owned by the requesting actor. Scoping by actor
// prevents one user from probing another user's operation state.
func (r *Repository) Mutation(ctx context.Context, actorUserID, operationID string) (Mutation, error) {
	parsed, err := uuid.Parse(operationID)
	if err != nil {
		return Mutation{}, ErrNotFound
	}
	row := r.pool.QueryRow(ctx, `SELECT id,idempotency_key,actor_user_id,COALESCE(organization_id,''),kind,
			request_hash,status,COALESCE(provider_resource_id,''),COALESCE(safe_error_code,''),attempts,created_at,updated_at
		FROM organization_mutations WHERE id=$1 AND actor_user_id=$2`, parsed, actorUserID)
	mutation, err := scanMutation(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return Mutation{}, ErrNotFound
	}
	return mutation, err
}

// SettleMutation records the terminal or reconciling outcome of an operation.
// Provider response bodies and provider error text are never stored.
func SettleMutation(ctx context.Context, db Querier, operationID string, status MutationStatus, providerResourceID, safeErrorCode, organizationID string) error {
	parsed, err := uuid.Parse(operationID)
	if err != nil {
		return ErrNotFound
	}
	_, err = db.Exec(ctx, `UPDATE organization_mutations SET
			status=$2,
			provider_resource_id=COALESCE(NULLIF($3,''),provider_resource_id),
			safe_error_code=NULLIF($4,''),
			organization_id=COALESCE(organization_id,NULLIF($5,'')),
			updated_at=now()
		WHERE id=$1`, parsed, string(status), providerResourceID, safeErrorCode, organizationID)
	return err
}

// SettleMutationByID completes one operation a signed webhook has confirmed by
// Exec's own operation stamp. This is the exact link for a create, whose
// provider resource identifier could not be known before the call was made.
func SettleMutationByID(ctx context.Context, db Querier, operationID string, status MutationStatus, providerResourceID, organizationID string) error {
	parsed, err := uuid.Parse(operationID)
	if err != nil {
		return nil
	}
	_, err = db.Exec(ctx, `UPDATE organization_mutations SET
			status=$2,
			provider_resource_id=COALESCE(NULLIF($3,''),provider_resource_id),
			organization_id=COALESCE(organization_id,NULLIF($4,'')),
			safe_error_code=NULL,
			updated_at=now()
		WHERE id=$1 AND status IN ('pending','reconciling')`,
		parsed, string(status), providerResourceID, organizationID)
	return err
}

// SettleMutationsForProviderResource completes any reconciling operation whose
// provider resource a signed webhook has now confirmed.
func SettleMutationsForProviderResource(ctx context.Context, db Querier, providerResourceID string, status MutationStatus) error {
	if providerResourceID == "" {
		return nil
	}
	_, err := db.Exec(ctx, `UPDATE organization_mutations
		SET status=$2, safe_error_code=NULL, updated_at=now()
		WHERE provider_resource_id=$1 AND status IN ('pending','reconciling')`,
		providerResourceID, string(status))
	return err
}

// --- helpers ----------------------------------------------------------------

func paginate[T any](items []T, limit int, position func(T) Cursor) Page[T] {
	if len(items) > limit {
		trimmed := items[:limit]
		return Page[T]{Items: trimmed, NextCursor: position(trimmed[len(trimmed)-1]).Encode()}
	}
	return Page[T]{Items: items, NextCursor: ""}
}

func nullableText(value string) any {
	if value == "" {
		return nil
	}
	return value
}

type scannable interface{ Scan(...any) error }

func scanOrganization(row scannable) (Organization, error) {
	var organization Organization
	var status string
	if err := row.Scan(&organization.ID, &organization.Name, &organization.Slug, &organization.ImageURL,
		&organization.CreatedByUserID, &status, &organization.Version, &organization.ArchivedAt,
		&organization.CreatedAt, &organization.UpdatedAt); err != nil {
		return Organization{}, err
	}
	organization.VerificationStatus = VerificationStatus(status)
	return organization, nil
}

func scanOrganizationInto(row scannable, organization *Organization, extra *string) error {
	var status string
	if err := row.Scan(&organization.ID, &organization.Name, &organization.Slug, &organization.ImageURL,
		&organization.CreatedByUserID, &status, &organization.Version, &organization.ArchivedAt,
		&organization.CreatedAt, &organization.UpdatedAt, extra); err != nil {
		return err
	}
	organization.VerificationStatus = VerificationStatus(status)
	return nil
}

func scanMutation(row scannable) (Mutation, error) {
	var mutation Mutation
	var id uuid.UUID
	var status string
	if err := row.Scan(&id, &mutation.IdempotencyKey, &mutation.ActorUserID, &mutation.OrganizationID,
		&mutation.Kind, &mutation.RequestHash, &status, &mutation.ProviderResourceID,
		&mutation.SafeErrorCode, &mutation.Attempts, &mutation.CreatedAt, &mutation.UpdatedAt); err != nil {
		return Mutation{}, err
	}
	mutation.ID = id.String()
	mutation.Status = MutationStatus(status)
	return mutation, nil
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}
