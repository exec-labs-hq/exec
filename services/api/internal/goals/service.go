package goals

import (
	"context"
	"errors"
	"time"

	"github.com/exec/api/internal/cloudrepos"
)

// Service applies complete, monotonic device projections. It never accepts a
// client-supplied actor identity; handlers supply the verified user and active
// organization resolved by middleware.
type Service struct{ repo *Repository }

func NewService(repo *Repository) *Service { return &Service{repo: repo} }

func (s *Service) ListGoals(ctx context.Context, organizationID, actorUserID string, filter ListFilter) ([]Goal, string, error) {
	return s.repo.ListGoals(ctx, organizationID, actorUserID, filter)
}

func (s *Service) GetGoal(ctx context.Context, organizationID, actorUserID, goalID string) (Goal, error) {
	if !identifierPattern.MatchString(goalID) {
		return Goal{}, ErrNotFound
	}
	return s.repo.GetGoalWithLatestRun(ctx, organizationID, actorUserID, goalID)
}

func (s *Service) ListRuns(ctx context.Context, organizationID, actorUserID, goalID, cursor string, limit int) ([]RunSummary, string, error) {
	if _, err := s.GetGoal(ctx, organizationID, actorUserID, goalID); err != nil {
		return nil, "", err
	}
	return s.repo.ListRuns(ctx, goalID, cursor, limit)
}

// PutGoal stores a complete Goal projection from its owner. Replays and stale
// versions succeed without changing state so a durable local outbox can retry
// after a lost response or network outage.
func (s *Service) PutGoal(ctx context.Context, organizationID, actorUserID string, input GoalProjection) (*Goal, error) {
	projection := input.Normalized()
	if err := projection.Validate(); err != nil {
		return nil, err
	}
	err := s.repo.InTx(ctx, func(q Querier) error {
		existing, err := s.repo.lockGoal(ctx, q, projection.ID)
		switch {
		case errors.Is(err, ErrNotFound):
			repositoryID, err := cloudrepos.Resolve(ctx, q, organizationID, projection.Project)
			if err != nil {
				return err
			}
			return s.repo.insertGoal(ctx, q, organizationID, actorUserID, repositoryID, projection)
		case err != nil:
			return err
		}
		if existing.OrganizationID != organizationID || existing.OwnerUserID != actorUserID {
			return ErrIDTaken
		}
		if existing.Key != projection.Key || existing.Slug != projection.Slug || existing.Origin != projection.Origin {
			return ErrImmutable
		}
		bound, err := s.repo.repositoryIdentity(ctx, q, existing.CloudRepositoryID)
		if err != nil {
			return err
		}
		incoming := projection.Project.Normalize()
		if bound.Origin != incoming.Origin || bound.CanonicalRemote != incoming.CanonicalRemote {
			return ErrImmutable
		}
		if projection.Version <= existing.Version {
			return nil
		}
		return s.repo.updateGoal(ctx, q, projection)
	})
	if err != nil {
		return nil, err
	}
	goal, err := s.repo.GetGoalWithLatestRun(ctx, organizationID, actorUserID, projection.ID)
	if errors.Is(err, ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &goal, nil
}

// PutRun stores a safe Run summary from the Goal owner. Runs stay append-only
// identities, but their summary advances monotonically as local work proceeds.
func (s *Service) PutRun(ctx context.Context, organizationID, actorUserID, goalID string, input RunProjection) (RunSummary, error) {
	projection := input.Normalized()
	if projection.GoalID != goalID || projection.Validate() != nil {
		return RunSummary{}, ErrValidation
	}
	err := s.repo.InTx(ctx, func(q Querier) error {
		goal, err := s.repo.lockGoal(ctx, q, goalID)
		if err != nil {
			return err
		}
		if goal.OrganizationID != organizationID || goal.OwnerUserID != actorUserID {
			return ErrNotFound
		}
		if projection.GoalVersion > goal.Version {
			return ErrValidation
		}
		existing, err := s.repo.lockRun(ctx, q, projection.ID)
		switch {
		case errors.Is(err, ErrNotFound):
			if err := s.repo.insertRun(ctx, q, organizationID, projection); err != nil {
				return err
			}
		case err != nil:
			return err
		case existing.GoalID != goalID:
			return ErrIDTaken
		case projection.Version <= existing.Version:
			return nil
		case existing.GoalVersion != projection.GoalVersion || existing.AttemptNo != projection.AttemptNo ||
			existing.Trigger != string(projection.Trigger) || !sameOptionalTime(existing.ScheduledFor, projection.ScheduledFor):
			return ErrImmutable
		default:
			if err := s.repo.updateRun(ctx, q, projection); err != nil {
				return err
			}
		}
		return s.repo.touchGoal(ctx, q, goalID)
	})
	if err != nil {
		return RunSummary{}, err
	}
	return s.repo.GetRun(ctx, goalID, projection.ID)
}

func sameOptionalTime(left, right *time.Time) bool {
	if left == nil || right == nil {
		return left == nil && right == nil
	}
	return left.Equal(*right)
}
