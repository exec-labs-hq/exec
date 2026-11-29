package runners_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/exec/api/internal/runners"
)

type storedEnrollment struct {
	runners.EnrollmentRecord
	leaseTokenSHA256, revokeReason *string
	leaseExpiresAt                 *time.Time
	createdAt, updatedAt           time.Time
}

type memoryStore struct {
	mu           sync.Mutex
	enrollments  map[string]*storedEnrollment
	challenges   map[string]*runners.ChallengeRecord
	deletedUsers map[string]bool
	failErr      error
}

func newMemoryStore() *memoryStore {
	return &memoryStore{enrollments: map[string]*storedEnrollment{}, challenges: map[string]*runners.ChallengeRecord{}, deletedUsers: map[string]bool{}}
}

func (m *memoryStore) CreateEnrollment(_ context.Context, p runners.CreateEnrollmentParams) (runners.EnrollmentRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failErr != nil || m.deletedUsers[p.UserID] {
		if m.failErr != nil {
			return runners.EnrollmentRecord{}, m.failErr
		}
		return runners.EnrollmentRecord{}, runners.ErrUnauthorized
	}
	var maxGen int64
	for _, e := range m.enrollments {
		if e.UserID == p.UserID && e.RunnerInstanceID == p.RunnerInstanceID {
			if e.IdentityGeneration > maxGen {
				maxGen = e.IdentityGeneration
			}
			if e.RevokedAt == nil {
				now, reason := p.Now, "superseded"
				e.RevokedAt, e.revokeReason, e.updatedAt = &now, &reason, now
				e.ClaimCodeSHA256, e.leaseTokenSHA256, e.leaseExpiresAt = nil, nil, nil
			}
		}
	}
	claimCopy := p.ClaimCodeSHA256
	rec := runners.EnrollmentRecord{
		ID: p.ID, UserID: p.UserID, OrganizationID: p.OrganizationID, HostID: p.HostID,
		RunnerInstanceID: p.RunnerInstanceID, PublicKey: append([]byte(nil), p.PublicKey...),
		KeyFingerprint: p.KeyFingerprint, ClaimCodeSHA256: &claimCopy, ClaimExpiresAt: p.ClaimExpiresAt,
		IdentityGeneration: maxGen + 1, UserActive: true,
	}
	m.enrollments[p.ID] = &storedEnrollment{EnrollmentRecord: rec, createdAt: p.Now, updatedAt: p.Now}
	return rec, nil
}

func (m *memoryStore) ListEnrollments(_ context.Context, userID string) ([]runners.EnrollmentSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failErr != nil {
		return nil, m.failErr
	}
	out := []runners.EnrollmentSummary{}
	for _, e := range m.enrollments {
		if e.UserID == userID {
			out = append(out, runners.EnrollmentSummary{
				EnrollmentID: e.ID, HostID: e.HostID, RunnerInstanceID: e.RunnerInstanceID,
				OrganizationID: e.OrganizationID, KeyFingerprint: e.KeyFingerprint,
				IdentityGeneration: e.IdentityGeneration, ClaimExpiresAtMs: e.ClaimExpiresAt.UnixMilli(),
				RevokeReason: e.revokeReason,
				CreatedAtMs:  e.createdAt.UnixMilli(), UpdatedAtMs: e.updatedAt.UnixMilli(),
			})
		}
	}
	return out, nil
}

func (m *memoryStore) RevokeEnrollment(_ context.Context, userID, enrollmentID string, reason *string, now time.Time) (time.Time, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failErr != nil {
		return time.Time{}, m.failErr
	}
	e, ok := m.enrollments[enrollmentID]
	if !ok || e.UserID != userID {
		return time.Time{}, runners.ErrNotFound
	}
	if e.RevokedAt == nil {
		e.RevokedAt = &now
	}
	if e.revokeReason == nil && reason != nil {
		e.revokeReason = reason
	}
	e.ClaimCodeSHA256, e.leaseTokenSHA256, e.leaseExpiresAt, e.updatedAt = nil, nil, nil, now
	return *e.RevokedAt, nil
}

func (m *memoryStore) CreateChallenge(_ context.Context, ch runners.ChallengeRecord, runnerInstanceID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failErr != nil {
		return m.failErr
	}
	e, ok := m.enrollments[ch.EnrollmentID]
	if !ok || m.deletedUsers[e.UserID] || e.RunnerInstanceID != runnerInstanceID {
		return runners.ErrUnauthorized
	}
	if e.RevokedAt != nil {
		if ch.Purpose == runners.PurposeRenew {
			return runners.ErrRevoked
		}
		return runners.ErrUnauthorized
	}
	m.challenges[ch.ID] = &ch
	return nil
}

func (m *memoryStore) ConsumeChallengeAndMintLease(_ context.Context, p runners.ConsumeChallengeParams) (runners.Lease, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failErr != nil {
		return runners.Lease{}, m.failErr
	}
	e, okE := m.enrollments[p.EnrollmentID]
	ch, okC := m.challenges[p.ChallengeID]
	if !okE || !okC {
		return runners.Lease{}, runners.ErrUnauthorized
	}
	snap := e.EnrollmentRecord
	snap.UserActive = !m.deletedUsers[e.UserID]
	if err := runners.VerifyChallengeConsumption(snap, *ch, p); err != nil {
		return runners.Lease{}, err
	}
	now, hash, exp := p.Now, p.LeaseTokenSHA256, p.LeaseExpiresAt
	ch.ConsumedAt = &now
	if p.Purpose == runners.PurposeClaim {
		e.ClaimedAt, e.ClaimCodeSHA256 = &now, nil
	}
	e.leaseTokenSHA256, e.leaseExpiresAt, e.updatedAt = &hash, &exp, now
	return leaseOf(e), nil
}

func (m *memoryStore) FindActiveLease(_ context.Context, leaseTokenSHA256 string, now time.Time) (runners.Lease, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.failErr != nil {
		return runners.Lease{}, m.failErr
	}
	for _, e := range m.enrollments {
		if e.leaseTokenSHA256 != nil && *e.leaseTokenSHA256 == leaseTokenSHA256 &&
			e.RevokedAt == nil && e.ClaimedAt != nil && e.leaseExpiresAt != nil &&
			e.leaseExpiresAt.After(now) && !m.deletedUsers[e.UserID] {
			return leaseOf(e), nil
		}
	}
	return runners.Lease{}, runners.ErrUnauthorized
}

func leaseOf(e *storedEnrollment) runners.Lease {
	var org string
	if e.OrganizationID != nil {
		org = *e.OrganizationID
	}
	return runners.Lease{EnrollmentID: e.ID, UserID: e.UserID, OrganizationID: org, RawOrganizationID: e.OrganizationID, IdentityGeneration: e.IdentityGeneration, ExpiresAt: *e.leaseExpiresAt}
}

func TestServiceLifecycleReplaySignatureDeletedUserAndExpiry(t *testing.T) {
	now := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	store := newMemoryStore()
	svc := runners.NewService(store, slog.New(slog.NewTextHandler(io.Discard, nil)), runners.WithClock(func() time.Time { return now }))
	ctx := context.Background()
	pub1, priv1, _ := ed25519.GenerateKey(rand.Reader)
	pub2, priv2, _ := ed25519.GenerateKey(rand.Reader)
	sign := func(k ed25519.PrivateKey, msg string) string {
		return base64.RawURLEncoding.EncodeToString(ed25519.Sign(k, []byte(msg)))
	}

	enroll := func(pub ed25519.PublicKey, boot string) runners.CreateEnrollmentResponse {
		res, err := svc.CreateEnrollment(ctx, "user_owner1", "org_team1", runners.CreateEnrollmentRequest{
			HostID: "host_1", RunnerInstanceID: "inst_1", PublicKey: base64.RawURLEncoding.EncodeToString(pub), BootstrapChallenge: boot,
		})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	first, second := enroll(pub1, "boot_1"), enroll(pub2, "boot_2")
	if first.IdentityGeneration != 1 || second.IdentityGeneration != 2 || !strings.HasPrefix(first.ClaimCode, runners.ClaimCodePrefix) {
		t.Fatalf("enroll generations = (%d, %d), claim=%q", first.IdentityGeneration, second.IdentityGeneration, first.ClaimCode)
	}
	if _, err := svc.CreateChallenge(ctx, runners.CreateChallengeRequest{EnrollmentID: first.EnrollmentID, RunnerInstanceID: "inst_1", Purpose: runners.PurposeClaim}); !errors.Is(err, runners.ErrUnauthorized) {
		t.Fatalf("superseded enrollment challenge = %v", err)
	}
	if _, err := svc.CreateChallenge(ctx, runners.CreateChallengeRequest{EnrollmentID: second.EnrollmentID, RunnerInstanceID: "wrong", Purpose: runners.PurposeClaim}); !errors.Is(err, runners.ErrUnauthorized) {
		t.Fatalf("mismatched instance = %v", err)
	}

	claimCh, err := svc.CreateChallenge(ctx, runners.CreateChallengeRequest{EnrollmentID: second.EnrollmentID, RunnerInstanceID: "inst_1", Purpose: runners.PurposeClaim})
	if err != nil || claimCh.SigningPayload != "exec-runner-pop-v1:claim:"+second.EnrollmentID+":inst_1:"+claimCh.Nonce {
		t.Fatalf("claim challenge = %+v, err=%v", claimCh, err)
	}
	tryClaim := func(code, chID, sig string) (runners.LeaseResponse, error) {
		return svc.Claim(ctx, runners.ClaimRequest{EnrollmentID: second.EnrollmentID, RunnerInstanceID: "inst_1", ClaimCode: code, ChallengeID: chID, Signature: sig})
	}
	for _, bad := range [][2]string{{second.ClaimCode, sign(priv1, claimCh.SigningPayload)}, {first.ClaimCode, sign(priv2, claimCh.SigningPayload)}} {
		if _, err := tryClaim(bad[0], claimCh.ChallengeID, bad[1]); !errors.Is(err, runners.ErrUnauthorized) {
			t.Fatalf("bad claim err = %v, want ErrUnauthorized", err)
		}
	}
	claimed, err := tryClaim(second.ClaimCode, claimCh.ChallengeID, sign(priv2, claimCh.SigningPayload))
	if err != nil || !strings.HasPrefix(claimed.LeaseToken, runners.LeaseTokenPrefix) || claimed.IdentityGeneration != 2 {
		t.Fatalf("claim = %+v, err=%v", claimed, err)
	}
	claimCh2, _ := svc.CreateChallenge(ctx, runners.CreateChallengeRequest{EnrollmentID: second.EnrollmentID, RunnerInstanceID: "inst_1", Purpose: runners.PurposeClaim})
	for _, replay := range [][2]string{{claimCh.ChallengeID, claimCh.SigningPayload}, {claimCh2.ChallengeID, claimCh2.SigningPayload}} {
		if _, err := tryClaim(second.ClaimCode, replay[0], sign(priv2, replay[1])); !errors.Is(err, runners.ErrUnauthorized) {
			t.Fatalf("replay claim (%s) err = %v, want ErrUnauthorized", replay[0], err)
		}
	}

	renewCh, _ := svc.CreateChallenge(ctx, runners.CreateChallengeRequest{EnrollmentID: second.EnrollmentID, RunnerInstanceID: "inst_1", Purpose: runners.PurposeRenew})
	renewed, err := svc.Renew(ctx, runners.RenewRequest{EnrollmentID: second.EnrollmentID, RunnerInstanceID: "inst_1", ChallengeID: renewCh.ChallengeID, Signature: sign(priv2, renewCh.SigningPayload)})
	if err != nil || renewed.LeaseToken == claimed.LeaseToken {
		t.Fatalf("renew = %+v, err=%v", renewed, err)
	}
	if _, err := svc.VerifyLease(ctx, claimed.LeaseToken); !errors.Is(err, runners.ErrUnauthorized) {
		t.Fatalf("rotated-out lease must fail: %v", err)
	}
	store.deletedUsers["user_owner1"] = true
	if _, err := svc.VerifyLease(ctx, renewed.LeaseToken); !errors.Is(err, runners.ErrUnauthorized) {
		t.Fatalf("soft-deleted user lease must fail: %v", err)
	}
	store.deletedUsers["user_owner1"] = false
	now = now.Add(runners.LeaseTTL + time.Second)
	if _, err := svc.VerifyLease(ctx, renewed.LeaseToken); !errors.Is(err, runners.ErrUnauthorized) {
		t.Fatalf("expired lease must fail: %v", err)
	}
}
