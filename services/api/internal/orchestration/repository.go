package orchestration

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/exec/api/internal/db"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Repository is the explicit pgx persistence layer.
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

func (r *Repository) GetSettings(ctx context.Context, userID string) (Settings, bool, error) {
	var s Settings
	err := r.pool.QueryRow(ctx,
		`SELECT open_tabs_in_background, delegation_enabled, rsi_swarm_enabled FROM orchestration_settings WHERE user_id = $1`, userID).
		Scan(&s.OpenTabsInBackground, &s.DelegationEnabled, &s.RsiSwarmEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		return Settings{}, false, nil
	}
	return s, err == nil, err
}

func (r *Repository) UpsertSettings(ctx context.Context, userID string, s Settings) error {
	_, err := r.pool.Exec(ctx,
		`INSERT INTO orchestration_settings(user_id, open_tabs_in_background, delegation_enabled, rsi_swarm_enabled, updated_at)
		 VALUES ($1, $2, $3, $4, now())
		 ON CONFLICT (user_id) DO UPDATE SET
			open_tabs_in_background = EXCLUDED.open_tabs_in_background,
			delegation_enabled = EXCLUDED.delegation_enabled,
			rsi_swarm_enabled = EXCLUDED.rsi_swarm_enabled,
			updated_at = now()`,
		userID, s.OpenTabsInBackground, s.DelegationEnabled, s.RsiSwarmEnabled)
	return err
}

func (r *Repository) ListRoles(ctx context.Context, userID string) ([]Role, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, built_in, slug, name, summary, instructions, mutation_capability, planner_capability, can_delegate, skill_id
		   FROM orchestration_roles WHERE user_id = $1 ORDER BY built_in DESC, name`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	roles := []Role{}
	for rows.Next() {
		var role Role
		if err := rows.Scan(&role.ID, &role.BuiltIn, &role.Slug, &role.Name, &role.Summary,
			&role.Instructions, &role.MutationCapability, &role.PlannerCapability, &role.CanDelegate, &role.SkillID); err != nil {
			return nil, err
		}
		roles = append(roles, role)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range roles {
		candidates, err := candidatesFor(ctx, r.pool, roles[i].ID)
		if err != nil {
			return nil, err
		}
		roles[i].Candidates = candidates
	}
	return roles, nil
}

func candidatesFor(ctx context.Context, q db.Querier, roleID string) ([]RoleCandidate, error) {
	rows, err := q.Query(ctx,
		`SELECT position, interface_mode, harness_id, model_id, model_effort FROM orchestration_role_candidates WHERE role_id = $1 ORDER BY position`, roleID)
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

func (r *Repository) roleExists(ctx context.Context, q db.Querier, userID, roleID string) (bool, bool, error) {
	var builtIn bool
	err := q.QueryRow(ctx, `SELECT built_in FROM orchestration_roles WHERE user_id = $1 AND id = $2`, userID, roleID).Scan(&builtIn)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	return err == nil, builtIn, err
}

func (r *Repository) takenRoleNamesAndSlugs(ctx context.Context, q db.Querier, userID string) (map[string]bool, map[string]bool, error) {
	rows, err := q.Query(ctx, `SELECT lower(name), slug FROM orchestration_roles WHERE user_id = $1`, userID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	names, slugs := map[string]bool{}, map[string]bool{}
	for rows.Next() {
		var name, slug string
		if err := rows.Scan(&name, &slug); err != nil {
			return nil, nil, err
		}
		names[name], slugs[slug] = true, true
	}
	return names, slugs, rows.Err()
}

func (r *Repository) SaveRole(ctx context.Context, userID string, in RoleInput) (Role, error) {
	var saved Role
	err := r.inTx(ctx, func(q db.Querier) error {
		var id string
		skillUserID := skillOwner(userID, in.SkillID)
		if in.ID != nil {
			exists, _, err := r.roleExists(ctx, q, userID, *in.ID)
			if err != nil || !exists {
				if err == nil {
					return errRoleNotFound
				}
				return err
			}
			id = *in.ID
			if _, err := q.Exec(ctx,
				`UPDATE orchestration_roles SET name = $3, summary = $4, instructions = $5,
					mutation_capability = $6, planner_capability = $7, can_delegate = $8,
					skill_id = $9, skill_user_id = $10, updated_at = now()
				 WHERE user_id = $1 AND id = $2`,
				userID, id, in.Name, in.Summary, in.Instructions,
				in.MutationCapability, in.PlannerCapability, in.CanDelegate, in.SkillID, skillUserID); err != nil {
				return err
			}
		} else {
			var clientReqID *string
			if in.ClientRequestID != nil {
				trimmed := strings.TrimSpace(*in.ClientRequestID)
				clientReqID = &trimmed
				var existingID string
				err := q.QueryRow(ctx, `SELECT id FROM orchestration_roles WHERE user_id = $1 AND client_request_id = $2`, userID, trimmed).Scan(&existingID)
				if err == nil {
					saved, err = r.readRoleTx(ctx, q, userID, existingID)
					return err
				}
				if !errors.Is(err, pgx.ErrNoRows) {
					return err
				}
			}
			id = "role_" + uuid.NewString()
			name, slug := in.Name, slugify(in.Name, id)
			if clientReqID != nil {
				names, slugs, err := r.takenRoleNamesAndSlugs(ctx, q, userID)
				if err != nil {
					return err
				}
				name, slug = resolveRoleNameCollision(in.Name, id, names, slugs)
			}
			if _, err := q.Exec(ctx,
				`INSERT INTO orchestration_roles(
					id, user_id, built_in, slug, name, summary, instructions,
					mutation_capability, planner_capability, can_delegate, skill_id, skill_user_id,
					client_request_id, created_at, updated_at)
				 VALUES ($1, $2, false, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, now(), now())`,
				id, userID, slug, name, in.Summary, in.Instructions,
				in.MutationCapability, in.PlannerCapability, in.CanDelegate, in.SkillID, skillUserID, clientReqID); err != nil {
				if uniqueViolation(err) {
					return errSlugTaken
				}
				return err
			}
		}
		if _, err := q.Exec(ctx, `DELETE FROM orchestration_role_candidates WHERE role_id = $1`, id); err != nil {
			return err
		}
		if err := insertCandidates(ctx, q, id, in.Candidates); err != nil {
			return err
		}
		role, err := r.readRoleTx(ctx, q, userID, id)
		saved = role
		return err
	})
	// Two saves with one client request id race to insert. The loser fails on the
	// unique index after the winner commits, so the retry returns the winner's role.
	if errors.Is(err, errSlugTaken) && in.ID == nil && in.ClientRequestID != nil {
		if existing, ok := r.roleForClientRequest(ctx, userID, strings.TrimSpace(*in.ClientRequestID)); ok {
			return existing, nil
		}
	}
	return saved, err
}

func (r *Repository) roleForClientRequest(ctx context.Context, userID, clientRequestID string) (Role, bool) {
	var id string
	if err := r.pool.QueryRow(ctx,
		`SELECT id FROM orchestration_roles WHERE user_id = $1 AND client_request_id = $2`,
		userID, clientRequestID).Scan(&id); err != nil {
		return Role{}, false
	}
	role, err := r.readRoleTx(ctx, r.pool, userID, id)
	return role, err == nil
}

func skillOwner(userID string, skillID *string) *string {
	if skillID == nil {
		return nil
	}
	return &userID
}

func insertCandidates(ctx context.Context, q db.Querier, roleID string, candidates []RoleCandidateInput) error {
	for position, candidate := range candidates {
		if position >= maxCandidates {
			break
		}
		if _, err := q.Exec(ctx,
			`INSERT INTO orchestration_role_candidates(role_id, position, interface_mode, harness_id, model_id, model_effort) VALUES ($1, $2, $3, $4, $5, $6)`,
			roleID, position, candidate.InterfaceMode, candidate.HarnessID, candidate.ModelID, candidate.ModelEffort); err != nil {
			return err
		}
	}
	return nil
}

func (r *Repository) readRoleTx(ctx context.Context, q db.Querier, userID, id string) (Role, error) {
	var role Role
	if err := q.QueryRow(ctx,
		`SELECT id, built_in, slug, name, summary, instructions, mutation_capability, planner_capability, can_delegate, skill_id
		   FROM orchestration_roles WHERE user_id = $1 AND id = $2`, userID, id).
		Scan(&role.ID, &role.BuiltIn, &role.Slug, &role.Name, &role.Summary,
			&role.Instructions, &role.MutationCapability, &role.PlannerCapability, &role.CanDelegate, &role.SkillID); err != nil {
		return Role{}, err
	}
	var err error
	role.Candidates, err = candidatesFor(ctx, q, id)
	return role, err
}

// DeleteRole removes a non-built-in role this user owns.
func (r *Repository) DeleteRole(ctx context.Context, userID, roleID string) error {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM orchestration_roles
		   WHERE user_id = $1 AND id = $2 AND built_in = false`, userID, roleID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errRoleNotRemovable
	}
	return nil
}

// -- skills -------------------------------------------------------------------

func (r *Repository) ListSkills(ctx context.Context, userID string) ([]Skill, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, name, slug, body, created_at, updated_at
		   FROM orchestration_skills WHERE user_id = $1 ORDER BY name`, userID)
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

func (r *Repository) SaveSkill(ctx context.Context, userID string, in SkillInput) (Skill, error) {
	var saved Skill
	now := time.Now().UTC()
	if in.ID != nil {
		tag, err := r.pool.Exec(ctx,
			`UPDATE orchestration_skills SET name = $3, body = $4, updated_at = now()
			   WHERE user_id = $1 AND id = $2`, userID, *in.ID, in.Name, in.Body)
		if err != nil {
			return Skill{}, err
		}
		if tag.RowsAffected() == 0 {
			return Skill{}, errSkillNotFound
		}
		return r.readSkill(ctx, userID, *in.ID)
	}
	id := "skill_" + uuid.NewString()
	slug := slugify(in.Name, id)
	_, err := r.pool.Exec(ctx,
		`INSERT INTO orchestration_skills(id, user_id, name, slug, body, created_at, updated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $6)`,
		id, userID, in.Name, slug, in.Body, now)
	if err != nil {
		if uniqueViolation(err) {
			return Skill{}, errSlugTaken
		}
		return Skill{}, err
	}
	saved = Skill{ID: id, Name: in.Name, Slug: slug, Body: in.Body, CreatedAt: now, UpdatedAt: now}
	return saved, nil
}

func (r *Repository) readSkill(ctx context.Context, userID, id string) (Skill, error) {
	var s Skill
	err := r.pool.QueryRow(ctx,
		`SELECT id, name, slug, body, created_at, updated_at
		   FROM orchestration_skills WHERE user_id = $1 AND id = $2`, userID, id).
		Scan(&s.ID, &s.Name, &s.Slug, &s.Body, &s.CreatedAt, &s.UpdatedAt)
	return s, err
}

func (r *Repository) DeleteSkill(ctx context.Context, userID, skillID string) error {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM orchestration_skills WHERE user_id = $1 AND id = $2`, userID, skillID)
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
