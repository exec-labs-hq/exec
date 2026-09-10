package loops

import (
	"context"
	"errors"

	"github.com/exec/api/internal/cloudrepos"
)

// Service enforces authorization and applies projections. It never trusts a
// client-supplied actor: the caller passes the verified user and organization
// resolved by middleware.
type Service struct{ repo *Repository }

// NewService builds the Loops service.
func NewService(repo *Repository) *Service { return &Service{repo: repo} }

// ListLoops returns the organization's visible Loops.
func (s *Service) ListLoops(ctx context.Context, organizationID, actorUserID string, filter ListFilter) ([]Loop, string, error) {
	return s.repo.ListLoops(ctx, organizationID, actorUserID, filter)
}

// GetLoop returns one visible Loop with its latest Run.
func (s *Service) GetLoop(ctx context.Context, organizationID, actorUserID, loopID string) (Loop, error) {
	if !ValidIdentifier(loopID) {
		return Loop{}, ErrNotFound
	}
	return s.repo.GetLoopWithLatestRun(ctx, organizationID, actorUserID, loopID)
}

// ListRuns returns one Loop's Run history.
//
// Visibility is resolved through the Loop, so a private Project's Run history is
// exactly as private as the Loop that produced it.
func (s *Service) ListRuns(ctx context.Context, organizationID, actorUserID, loopID, cursor string, limit int) ([]RunSummary, string, error) {
	if _, err := s.GetLoop(ctx, organizationID, actorUserID, loopID); err != nil {
		return nil, "", err
	}
	return s.repo.ListRuns(ctx, loopID, cursor, limit)
}

// PutLoop applies a definition projection from the owning device.
//
// It returns the stored Loop, or nil once the Loop is tombstoned. Three outcomes
// are deliberately distinguished:
//
//   - the identifier is free, or already this person's: the projection is stored;
//   - the identifier belongs to somebody else: ErrIDTaken, with nothing about the
//     existing record disclosed, because returning it would leak another
//     organization's Loop to whoever guessed its id;
//   - the incoming version is not newer: the stored state is returned unchanged.
//     A repeat is how a device that lost a response behaves, not an error.
func (s *Service) PutLoop(ctx context.Context, organizationID, actorUserID string, in LoopProjection) (*Loop, error) {
	projection := in.Normalized()
	if err := projection.Validate(); err != nil {
		return nil, err
	}
	err := s.repo.InTx(ctx, func(q Querier) error {
		existing, err := s.repo.lockLoop(ctx, q, projection.ID)
		switch {
		case errors.Is(err, ErrNotFound):
			repositoryID, err := cloudrepos.Resolve(ctx, q, organizationID, projection.Project)
			if err != nil {
				return err
			}
			return s.repo.insertLoop(ctx, q, organizationID, actorUserID, repositoryID, projection)
		case err != nil:
			return err
		}
		if existing.OrganizationID != organizationID || existing.OwnerUserID != actorUserID {
			return ErrIDTaken
		}
		if existing.Type != projection.Type {
			return ErrImmutable
		}
		// A Loop cannot change Projects: every Run already recorded against it was
		// prepared in the old one. Checked by reading the bound repository rather
		// than by resolving the incoming identity, because resolving would create
		// a repository row as a side effect of a check that is about to fail.
		bound, err := s.repo.repositoryIdentity(ctx, q, existing.CloudRepositoryID)
		if err != nil {
			return err
		}
		if bound.Origin != projection.Project.Origin || bound.CanonicalRemote != projection.Project.CanonicalRemote {
			return ErrImmutable
		}
		if projection.Version <= existing.Version {
			return nil
		}
		return s.repo.updateLoop(ctx, q, projection)
	})
	if err != nil {
		return nil, err
	}
	loop, err := s.repo.GetLoopWithLatestRun(ctx, organizationID, actorUserID, projection.ID)
	if errors.Is(err, ErrNotFound) {
		// Tombstoned, by this projection or an earlier one.
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &loop, nil
}

// PutRun applies a Run summary projection from the owning device.
//
// Only the Loop's owner may write its Runs. This is not the broader write
// capability an organization admin holds: a Run summary is a claim about what
// happened on one person's Mac, and only that Mac is in a position to make it.
//
// A tombstoned Loop still accepts Run projections. A device that deletes a Loop
// while a Run is settling must still be able to record how that Run ended, and
// refusing would strand the outbox row forever.
func (s *Service) PutRun(ctx context.Context, organizationID, actorUserID, loopID string, in RunProjection) (RunSummary, error) {
	if in.LoopID != loopID {
		return RunSummary{}, ErrValidation
	}
	if err := in.Validate(); err != nil {
		return RunSummary{}, err
	}
	err := s.repo.InTx(ctx, func(q Querier) error {
		// Always lock the Loop before the Run, so two projections for one Loop can
		// never deadlock against each other.
		loop, err := s.repo.lockLoop(ctx, q, loopID)
		if err != nil {
			return err
		}
		if loop.OrganizationID != organizationID || loop.OwnerUserID != actorUserID {
			return ErrNotFound
		}
		if in.DefinitionVersion > loop.Version {
			// The Run claims to have been admitted against a definition this service
			// has never seen. Accepting it would show history that contradicts the
			// definition beside it; the device retries after its definition lands.
			return ErrValidation
		}
		existingLoopID, existingVersion, err := s.repo.lockRun(ctx, q, in.ID)
		switch {
		case errors.Is(err, ErrNotFound):
			return s.repo.insertRun(ctx, q, organizationID, in)
		case err != nil:
			return err
		case existingLoopID != loopID:
			return ErrIDTaken
		case in.Version <= existingVersion:
			return nil
		}
		return s.repo.updateRun(ctx, q, in)
	})
	if err != nil {
		return RunSummary{}, err
	}
	return s.repo.GetRun(ctx, loopID, in.ID)
}
