package orchestration

import (
	"context"

	"github.com/exec/api/internal/db"
)

// ListBuiltinRoleRoutes reads the small, organization-owned set of route overrides.
func (r *Repository) ListBuiltinRoleRoutes(ctx context.Context, orgID string) ([]BuiltinRoleRoute, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT role_id, position, interface_mode, harness_id, model_id, model_effort
		   FROM orchestration_builtin_role_candidates WHERE organization_id = $1 ORDER BY role_id, position`, orgID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	routes := map[string]*BuiltinRoleRoute{}
	order := []string{}
	for rows.Next() {
		var roleID string
		var candidate RoleCandidate
		if err := rows.Scan(&roleID, &candidate.Position, &candidate.InterfaceMode, &candidate.HarnessID, &candidate.ModelID, &candidate.ModelEffort); err != nil {
			return nil, err
		}
		route := routes[roleID]
		if route == nil {
			route = &BuiltinRoleRoute{RoleID: roleID, Candidates: []RoleCandidate{}}
			routes[roleID] = route
			order = append(order, roleID)
		}
		route.Candidates = append(route.Candidates, candidate)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	result := make([]BuiltinRoleRoute, 0, len(order))
	for _, roleID := range order {
		result = append(result, *routes[roleID])
	}
	return result, nil
}

// SaveBuiltinRoleRoute atomically replaces the candidate route for one shipped role.
func (r *Repository) SaveBuiltinRoleRoute(ctx context.Context, orgID, roleID string, candidates []RoleCandidateInput) error {
	return r.inTx(ctx, func(q db.Querier) error {
		if _, err := q.Exec(ctx,
			`DELETE FROM orchestration_builtin_role_candidates WHERE organization_id = $1 AND role_id = $2`, orgID, roleID); err != nil {
			return err
		}
		for position, candidate := range candidates {
			if _, err := q.Exec(ctx,
				`INSERT INTO orchestration_builtin_role_candidates(organization_id, role_id, position, interface_mode, harness_id, model_id, model_effort)
				 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
				orgID, roleID, position, candidate.InterfaceMode, candidate.HarnessID, candidate.ModelID, candidate.ModelEffort); err != nil {
				return err
			}
		}
		return nil
	})
}

func (r *Repository) BuiltinRoleRoute(ctx context.Context, orgID, roleID string) (BuiltinRoleRoute, error) {
	routes, err := r.ListBuiltinRoleRoutes(ctx, orgID)
	if err != nil {
		return BuiltinRoleRoute{}, err
	}
	for _, route := range routes {
		if route.RoleID == roleID {
			return route, nil
		}
	}
	return BuiltinRoleRoute{RoleID: roleID, Candidates: []RoleCandidate{}}, nil
}
