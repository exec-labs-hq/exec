package orchestration

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// skillPreviewRunes bounds Preview. A description is one short line, so this is generous.
const skillPreviewRunes = 512

// ListSkillSummaries reads only a bounded prefix of each body, never the whole column.
func (r *Repository) ListSkillSummaries(ctx context.Context, userID string) ([]SkillSummary, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, name, slug, left(ltrim(body, E' \t\r\n'), $2), created_at, updated_at
		   FROM orchestration_skills WHERE user_id = $1 ORDER BY name`, userID, skillPreviewRunes)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	skills := []SkillSummary{}
	for rows.Next() {
		var s SkillSummary
		if err := rows.Scan(&s.ID, &s.Name, &s.Slug, &s.Preview, &s.CreatedAt, &s.UpdatedAt); err != nil {
			return nil, err
		}
		skills = append(skills, s)
	}
	return skills, rows.Err()
}

// GetSkill reads one skill of the user, body included.
func (r *Repository) GetSkill(ctx context.Context, userID, id string) (Skill, error) {
	skill, err := r.readSkill(ctx, userID, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Skill{}, errSkillNotFound
	}
	return skill, err
}
