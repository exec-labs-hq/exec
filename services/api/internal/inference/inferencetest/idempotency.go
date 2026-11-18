package inferencetest

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/exec/api/internal/inference"
)

// IdempotencyStore is an in-memory inference.IdempotencyStore with the same
// rules as the database one. Share one between Gateways to model a restart: the
// record outlives the process that wrote it.
type IdempotencyStore struct {
	// Now is the clock; nil means time.Now. Tests advance it to expire leases.
	Now func() time.Time
	// ClaimErr, when set, fails every Claim.
	ClaimErr error

	mu      sync.Mutex
	next    int
	records map[[2]string]*record
}

type record struct {
	seq           int
	digest, token string
	completed     bool
	unknown       bool
	response      []byte
	claimedAt     time.Time
}

var _ inference.IdempotencyStore = (*IdempotencyStore)(nil)

func (s *IdempotencyStore) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *IdempotencyStore) Claim(_ context.Context, owner inference.Owner, key, digest string) (inference.Claim, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ClaimErr != nil {
		return inference.Claim{}, s.ClaimErr
	}
	if s.records == nil {
		s.records = map[[2]string]*record{}
	}
	id := [2]string{owner.UserID, key}
	current, exists := s.records[id]
	now := s.now()
	expired := exists && now.Sub(current.claimedAt) >= inference.IdempotencyRetention
	switch {
	case !exists || expired:
		s.next++
		token := "claim-" + strconv.Itoa(s.next)
		s.records[id] = &record{seq: s.next, digest: digest, token: token, claimedAt: now}
		return inference.Claim{State: inference.ClaimAcquired, Token: token}, nil
	case current.digest != digest:
		return inference.Claim{State: inference.ClaimMismatch}, nil
	case current.completed:
		return inference.Claim{State: inference.ClaimReplay, Response: current.response}, nil
	case current.unknown || now.Sub(current.claimedAt) >= inference.IdempotencyLease:
		return inference.Claim{State: inference.ClaimOutcomeUnknown}, nil
	default:
		return inference.Claim{State: inference.ClaimInProgress}, nil
	}
}

func (s *IdempotencyStore) Complete(_ context.Context, owner inference.Owner, key, token string, response []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.records[[2]string{owner.UserID, key}]
	if current == nil || current.token != token || current.completed {
		return errors.New("inferencetest: idempotency claim was lost")
	}
	current.completed, current.response = true, response
	return nil
}

func (s *IdempotencyStore) Release(_ context.Context, owner inference.Owner, key, token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := [2]string{owner.UserID, key}
	if current := s.records[id]; current != nil && current.token == token && !current.completed {
		delete(s.records, id)
	}
	return nil
}

func (s *IdempotencyStore) MarkUnknown(_ context.Context, owner inference.Owner, key, token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if current := s.records[[2]string{owner.UserID, key}]; current != nil && current.token == token && !current.completed {
		current.unknown = true
	}
	return nil
}

// Responses returns every completed answer in claim acquisition order.
func (s *IdempotencyStore) Responses() [][]byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	var completed []*record
	for _, current := range s.records {
		if current.completed {
			completed = append(completed, current)
		}
	}
	slices.SortFunc(completed, func(a, b *record) int {
		return cmp.Compare(a.seq, b.seq)
	})
	out := make([][]byte, 0, len(completed))
	for _, current := range completed {
		out = append(out, append([]byte(nil), current.response...))
	}
	return out
}
