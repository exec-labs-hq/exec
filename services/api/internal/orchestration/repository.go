package orchestration

import (
	"context"
	"errors"
	"time"

	"github.com/exec/api/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Repository is the explicit pgx persistence layer. It holds no policy:
// capability checks live in the HTTP layer, and seeding and validation live in
// service.go.
type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

func (r *Repository) inTx(ctx context.Context, fn func(db.Querier) error) error {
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

func uniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// -- settings -----------------------------------------------------------------

func (r *Repository) GetSettings(ctx context.Context, orgID string) (Settings, bool, error) {
	var s Settings
	err := r.pool.QueryRow(ctx,
		`SELECT max_active_workers, max_active_mutation_workers, open_tabs_in_background, delegation_enabled
		   FROM orchestration_settings WHERE organization_id = $1`, orgID).
		Scan(&s.MaxActiveWorkers, &s.MaxActiveMutationWorkers, &s.OpenTabsInBackground, &s.DelegationEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return Settings{}, false, nil
	}
	if err != nil {
		return Settings{}, false, err
	}
	return s, true, nil
}

func (r *Repository) UpsertSettings(ctx context.Context, orgID string, s Settings) error {
	_, err := r.pool.Exec(ctx,
		`INSERT INTO orchestration_settings(
			organization_id, max_active_workers, max_active_mutation_workers,
			open_tabs_in_background, delegation_enabled, updated_at)
		 VALUES ($1, $2, $3, $4, $5, now())
		 ON CONFLICT (organization_id) DO UPDATE SET
			max_active_workers = EXCLUDED.max_active_workers,
			max_active_mutation_workers = EXCLUDED.max_active_mutation_workers,
			open_tabs_in_background = EXCLUDED.open_tabs_in_background,
			delegation_enabled = EXCLUDED.delegation_enabled,
			updated_at = now()`,
		orgID, s.MaxActiveWorkers, s.MaxActiveMutationWorkers, s.OpenTabsInBackground, s.DelegationEnabled)
	return err
}

// -- roles --------------------------------------------------------------------

func (r *Repository) ListRoles(ctx context.Context, orgID string) ([]Role, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, built_in, slug, name, summary, instructions,
			mutation_capability, planner_capability, skill_id
		   FROM orchestration_roles WHERE organization_id = $1
		   ORDER BY built_in DESC, name`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	roles := []Role{}
	for rows.Next() {
		var role Role
		if err := rows.Scan(&role.ID, &role.BuiltIn, &role.Slug, &role.Name, &role.Summary,
			&role.Instructions, &role.MutationCapability, &role.PlannerCapability, &role.SkillID); err != nil {
			return nil, err
		}
		roles = append(roles, role)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range roles {
		candidates, err := r.candidatesFor(ctx, roles[i].ID)
		if err != nil {
			return nil, err
		}
		roles[i].Candidates = candidates
	}
	return roles, nil
}

func (r *Repository) candidatesFor(ctx context.Context, roleID string) ([]RoleCandidate, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT position, interface_mode, harness_id, model_id, model_effort
		   FROM orchestration_role_candidates WHERE role_id = $1 ORDER BY position`, roleID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	candidates := []RoleCandidate{}
	for rows.Next() {
		var c RoleCandidate
		if err := rows.Scan(&c.Position, &c.InterfaceMode, &c.HarnessID, &c.ModelID, &c.ModelEffort); err != nil {
			return nil, err
		}
		candidates = append(candidates, c)
	}
	return candidates, rows.Err()
}

// roleExists reports whether an id belongs to this organization, so an edit
// cannot reach across tenants.
func (r *Repository) roleExists(ctx context.Context, q db.Querier, orgID, roleID string) (bool, bool, error) {
	var builtIn bool
	err := q.QueryRow(ctx,
		`SELECT built_in FROM orchestration_roles WHERE organization_id = $1 AND id = $2`,
		orgID, roleID).Scan(&builtIn)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	return true, builtIn, nil
}

// SaveRole creates or replaces a role and its candidate route atomically.
// Returns errRoleNotFound when an edit targets an id outside the organization,
// and errSlugTaken on a duplicate slug.
func (r *Repository) SaveRole(ctx context.Context, orgID string, in RoleInput) (Role, error) {
	var saved Role
	err := r.inTx(ctx, func(q db.Querier) error {
		var id string
		skillOrgID := skillOrg(orgID, in.SkillID)
		if in.ID != nil {
			exists, _, err := r.roleExists(ctx, q, orgID, *in.ID)
			if err != nil {
				return err
			}
			if !exists {
				return errRoleNotFound
			}
			id = *in.ID
			if _, err := q.Exec(ctx,
				`UPDATE orchestration_roles SET
					name = $3, summary = $4, instructions = $5,
					mutation_capability = $6, planner_capability = $7,
					skill_id = $8, skill_org_id = $9, updated_at = now()
				 WHERE organization_id = $1 AND id = $2`,
				orgID, id, in.Name, in.Summary, in.Instructions,
				in.MutationCapability, in.PlannerCapability, in.SkillID, skillOrgID); err != nil {
				return err
			}
		} else {
			id = "role_" + uuid.NewString()
			slug := slugify(in.Name, id)
			if _, err := q.Exec(ctx,
				`INSERT INTO orchestration_roles(
					id, organization_id, built_in, slug, name, summary, instructions,
					mutation_capability, planner_capability, skill_id, skill_org_id, created_at, updated_at)
				 VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8, $9, $10, now(), now())`,
				id, orgID, slug, in.Name, in.Summary, in.Instructions,
				in.MutationCapability, in.PlannerCapability, in.SkillID, skillOrgID); err != nil {
				if uniqueViolation(err) {
					return errSlugTaken
				}
				return err
			}
		}
		if _, err := q.Exec(ctx,
			`DELETE FROM orchestration_role_candidates WHERE role_id = $1`, id); err != nil {
			return err
		}
		if err := insertCandidates(ctx, q, id, in.Candidates); err != nil {
			return err
		}
		role, err := r.readRoleTx(ctx, q, orgID, id)
		if err != nil {
			return err
		}
		saved = role
		return nil
	})
	return saved, err
}

func skillOrg(orgID string, skillID *string) *string {
	if skillID == nil {
		return nil
	}
	value := orgID
	return &value
}

func insertCandidates(ctx context.Context, q db.Querier, roleID string, candidates []RoleCandidateInput) error {
	for position, candidate := range candidates {
		if position >= maxCandidates {
			break
		}
		if _, err := q.Exec(ctx,
			`INSERT INTO orchestration_role_candidates(role_id, position, interface_mode, harness_id, model_id, model_effort)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
			roleID, position, candidate.InterfaceMode, candidate.HarnessID, candidate.ModelID, candidate.ModelEffort); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) readRoleTx(ctx context.Context, q db.Querier, orgID, id string) (Role, error) {
	var role Role
	if err := q.QueryRow(ctx,
		`SELECT id, built_in, slug, name, summary, instructions,
			mutation_capability, planner_capability, skill_id
		   FROM orchestration_roles WHERE organization_id = $1 AND id = $2`, orgID, id).
		Scan(&role.ID, &role.BuiltIn, &role.Slug, &role.Name, &role.Summary,
			&role.Instructions, &role.MutationCapability, &role.PlannerCapability, &role.SkillID); err != nil {
		return Role{}, err
	}
	rows, err := q.Query(ctx,
		`SELECT position, interface_mode, harness_id, model_id, model_effort
		   FROM orchestration_role_candidates WHERE role_id = $1 ORDER BY position`, id)
	if err != nil {
		return Role{}, err
	}
	defer rows.Close()
	role.Candidates = []RoleCandidate{}
	for rows.Next() {
		var c RoleCandidate
		if err := rows.Scan(&c.Position, &c.InterfaceMode, &c.HarnessID, &c.ModelID, &c.ModelEffort); err != nil {
			return Role{}, err
		}
		role.Candidates = append(role.Candidates, c)
	}
	return role, rows.Err()
}

// DeleteRole removes a non-built-in role this organization owns.
func (r *Repository) DeleteRole(ctx context.Context, orgID, roleID string) error {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM orchestration_roles
		   WHERE organization_id = $1 AND id = $2 AND built_in = false`, orgID, roleID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errRoleNotRemovable
	}
	return nil
}

// -- skills -------------------------------------------------------------------

func (r *Repository) ListSkills(ctx context.Context, orgID string) ([]Skill, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, name, slug, body, created_at, updated_at
		   FROM orchestration_skills WHERE organization_id = $1 ORDER BY name`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	skills := []Skill{}
	for rows.Next() {
		var s Skill
		if err := rows.Scan(&s.ID, &s.Name, &s.Slug, &s.Body, &s.CreatedAt, &s.UpdatedAt); err != nil {
			return nil, err
		}
		skills = append(skills, s)
	}
	return skills, rows.Err()
}

func (r *Repository) SaveSkill(ctx context.Context, orgID string, in SkillInput) (Skill, error) {
	var saved Skill
	now := time.Now().UTC()
	if in.ID != nil {
		tag, err := r.pool.Exec(ctx,
			`UPDATE orchestration_skills SET name = $3, body = $4, updated_at = now()
			   WHERE organization_id = $1 AND id = $2`, orgID, *in.ID, in.Name, in.Body)
		if err != nil {
			return Skill{}, err
		}
		if tag.RowsAffected() == 0 {
			return Skill{}, errSkillNotFound
		}
		return r.readSkill(ctx, orgID, *in.ID)
	}
	id := "skill_" + uuid.NewString()
	slug := slugify(in.Name, id)
	_, err := r.pool.Exec(ctx,
		`INSERT INTO orchestration_skills(id, organization_id, name, slug, body, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $6)`,
		id, orgID, in.Name, slug, in.Body, now)
	if err != nil {
		if uniqueViolation(err) {
			return Skill{}, errSlugTaken
		}
		return Skill{}, err
	}
	saved = Skill{ID: id, Name: in.Name, Slug: slug, Body: in.Body, CreatedAt: now, UpdatedAt: now}
	return saved, nil
}

func (r *Repository) readSkill(ctx context.Context, orgID, id string) (Skill, error) {
	var s Skill
	err := r.pool.QueryRow(ctx,
		`SELECT id, name, slug, body, created_at, updated_at
		   FROM orchestration_skills WHERE organization_id = $1 AND id = $2`, orgID, id).
		Scan(&s.ID, &s.Name, &s.Slug, &s.Body, &s.CreatedAt, &s.UpdatedAt)
	return s, err
}

func (r *Repository) DeleteSkill(ctx context.Context, orgID, skillID string) error {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM orchestration_skills WHERE organization_id = $1 AND id = $2`, orgID, skillID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errSkillNotFound
	}
	return nil
}

var (
	errRoleNotFound     = errors.New("role not found")
	errRoleNotRemovable = errors.New("role not removable")
	errSlugTaken        = errors.New("slug already exists")
	errSkillNotFound    = errors.New("skill not found")
)
