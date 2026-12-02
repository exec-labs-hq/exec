package orchestration

import (
	"context"
	"errors"
)

// Service is the policy layer over the repository. It seeds built-in roles,
// validates input, and clamps settings. Authorization (which member may read or
// write) is enforced by the HTTP capability middleware before a call reaches
// here; this layer trusts the user id it is given.
type Service struct{ repo *Repository }

func NewService(repo *Repository) *Service { return &Service{repo: repo} }

// Sentinel errors the handler maps to status codes.
var (
	ErrNotFound = errors.New("not found")
	ErrConflict = errors.New("conflict")
)

func (s *Service) GetSettings(ctx context.Context, userID string) (Settings, error) {
	settings, found, err := s.repo.GetSettings(ctx, userID)
	if err != nil {
		return Settings{}, err
	}
	if !found {
		return DefaultSettings(), nil
	}
	return settings, nil
}

func (s *Service) SaveSettings(ctx context.Context, userID string, in Settings) (Settings, error) {
	if err := s.repo.UpsertSettings(ctx, userID, in); err != nil {
		return Settings{}, err
	}
	return in, nil
}

// ListRoles returns the worker roles this user created. The built-in
// defaults are product code shipped in the desktop app, not stored rows,
// so they are not seeded, and never returned here. The client shows
// them alongside these, which keeps the defaults available even with no network.
func (s *Service) ListRoles(ctx context.Context, userID string) ([]Role, error) {
	return s.repo.ListRoles(ctx, userID)
}

func (s *Service) SaveRole(ctx context.Context, userID string, in RoleInput) (Role, error) {
	if err := validateRoleInput(in); err != nil {
		return Role{}, err
	}
	role, err := s.repo.SaveRole(ctx, userID, in)
	switch {
	case errors.Is(err, errRoleNotFound):
		return Role{}, ErrNotFound
	case errors.Is(err, errSlugTaken):
		return Role{}, ErrConflict
	case err != nil:
		return Role{}, err
	}
	return role, nil
}

func (s *Service) ListBuiltinRoleRoutes(ctx context.Context, userID string) ([]BuiltinRoleRoute, error) {
	return s.repo.ListBuiltinRoleRoutes(ctx, userID)
}

func (s *Service) SaveBuiltinRoleRoute(ctx context.Context, userID, roleID string, candidates []RoleCandidateInput) (BuiltinRoleRoute, error) {
	if err := validateBuiltinRoleRoute(roleID, candidates); err != nil {
		return BuiltinRoleRoute{}, err
	}
	if err := s.repo.SaveBuiltinRoleRoute(ctx, userID, roleID, candidates); err != nil {
		return BuiltinRoleRoute{}, err
	}
	route, err := s.repo.BuiltinRoleRoute(ctx, userID, roleID)
	if err != nil {
		return BuiltinRoleRoute{}, err
	}
	return route, nil
}

func (s *Service) DeleteBuiltinRoleRoute(ctx context.Context, userID, roleID string) error {
	if !builtinRoleIDs[roleID] {
		return invalid("That worker role cannot be configured.")
	}
	return s.repo.DeleteBuiltinRoleRoute(ctx, userID, roleID)
}

func (s *Service) DeleteRole(ctx context.Context, userID, roleID string) error {
	err := s.repo.DeleteRole(ctx, userID, roleID)
	if errors.Is(err, errRoleNotRemovable) {
		return ErrNotFound
	}
	return err
}

func (s *Service) ListSkills(ctx context.Context, userID string) ([]Skill, error) {
	return s.repo.ListSkills(ctx, userID)
}

func (s *Service) ListSkillSummaries(ctx context.Context, userID string) ([]SkillSummary, error) {
	return s.repo.ListSkillSummaries(ctx, userID)
}

// GetSkill answers ErrNotFound for a skill that is missing or belongs to another user.
func (s *Service) GetSkill(ctx context.Context, userID, skillID string) (Skill, error) {
	skill, err := s.repo.GetSkill(ctx, userID, skillID)
	if errors.Is(err, errSkillNotFound) {
		return Skill{}, ErrNotFound
	}
	return skill, err
}

func (s *Service) SaveSkill(ctx context.Context, userID string, in SkillInput) (Skill, error) {
	if err := validateSkillInput(in); err != nil {
		return Skill{}, err
	}
	skill, err := s.repo.SaveSkill(ctx, userID, in)
	switch {
	case errors.Is(err, errSkillNotFound):
		return Skill{}, ErrNotFound
	case errors.Is(err, errSlugTaken):
		return Skill{}, ErrConflict
	case err != nil:
		return Skill{}, err
	}
	return skill, nil
}

func (s *Service) DeleteSkill(ctx context.Context, userID, skillID string) error {
	err := s.repo.DeleteSkill(ctx, userID, skillID)
	if errors.Is(err, errSkillNotFound) {
		return ErrNotFound
	}
	return err
}
