package runners

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Service implements SSH runner enrollment, Ed25519 PoP verification, and lease rotation.
type Service struct {
	store  Store
	logger *slog.Logger
	now    func() time.Time
}

type Option func(*Service)

func WithClock(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.now = now
		}
	}
}

func NewService(store Store, logger *slog.Logger, opts ...Option) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	s := &Service{store: store, logger: logger, now: time.Now}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

func (s *Service) CreateEnrollment(ctx context.Context, userID, activeOrgID string, req CreateEnrollmentRequest) (CreateEnrollmentResponse, error) {
	if s == nil || s.store == nil {
		return CreateEnrollmentResponse{}, ErrUnavailable
	}
	hostID, instanceID, challenge := strings.TrimSpace(req.HostID), strings.TrimSpace(req.RunnerInstanceID), strings.TrimSpace(req.BootstrapChallenge)
	pubKey, err := decodeBase64Bytes(req.PublicKey, ed25519.PublicKeySize)
	if err != nil || !validIdentifier(userID) || !validIdentifier(hostID) || !validIdentifier(instanceID) || challenge == "" || len(challenge) > 512 {
		return CreateEnrollmentResponse{}, ErrInvalidInput
	}
	claimSecret, err := randomToken(ClaimCodePrefix)
	if err != nil {
		return CreateEnrollmentResponse{}, err
	}
	now := s.now().UTC()
	var orgPtr *string
	if trimmedOrg := strings.TrimSpace(activeOrgID); trimmedOrg != "" {
		orgPtr = &trimmedOrg
	}
	rec, err := s.store.CreateEnrollment(ctx, CreateEnrollmentParams{
		ID: "enr_" + uuid.NewString(), UserID: userID, OrganizationID: orgPtr,
		HostID: hostID, RunnerInstanceID: instanceID, PublicKey: pubKey,
		KeyFingerprint: keyFingerprint(pubKey), BootstrapChallengeSHA256: sha256Hex(challenge),
		ClaimCodeSHA256: sha256Hex(claimSecret), ClaimExpiresAt: now.Add(ClaimTTL), Now: now,
	})
	if err != nil {
		return CreateEnrollmentResponse{}, err
	}
	s.logger.InfoContext(ctx, "runner enrollment created", "enrollment_id", rec.ID, "identity_generation", rec.IdentityGeneration)
	return CreateEnrollmentResponse{
		EnrollmentID: rec.ID, ClaimCode: claimSecret, ClaimExpiresAtMs: rec.ClaimExpiresAt.UnixMilli(),
		IdentityGeneration: rec.IdentityGeneration, KeyFingerprint: rec.KeyFingerprint,
	}, nil
}

func (s *Service) ListEnrollments(ctx context.Context, userID string) ([]EnrollmentSummary, error) {
	if s == nil || s.store == nil {
		return nil, ErrUnavailable
	}
	return s.store.ListEnrollments(ctx, userID)
}

func (s *Service) RevokeEnrollment(ctx context.Context, userID, enrollmentID string, reason *string) (RevokeEnrollmentResponse, error) {
	if s == nil || s.store == nil {
		return RevokeEnrollmentResponse{}, ErrUnavailable
	}
	if !validIdentifier(enrollmentID) {
		return RevokeEnrollmentResponse{}, ErrNotFound
	}
	var cleanReason *string
	if reason != nil {
		trimmed := strings.TrimSpace(*reason)
		if len(trimmed) > 256 {
			return RevokeEnrollmentResponse{}, ErrInvalidInput
		}
		if trimmed != "" {
			cleanReason = &trimmed
		}
	}
	revokedAt, err := s.store.RevokeEnrollment(ctx, userID, enrollmentID, cleanReason, s.now().UTC())
	if err != nil {
		return RevokeEnrollmentResponse{}, err
	}
	s.logger.InfoContext(ctx, "runner enrollment revoked", "enrollment_id", enrollmentID)
	return RevokeEnrollmentResponse{EnrollmentID: enrollmentID, Revoked: true, RevokedAtMs: revokedAt.UnixMilli()}, nil
}

func (s *Service) CreateChallenge(ctx context.Context, req CreateChallengeRequest) (CreateChallengeResponse, error) {
	if s == nil || s.store == nil {
		return CreateChallengeResponse{}, ErrUnavailable
	}
	enrollmentID, instanceID, purpose := strings.TrimSpace(req.EnrollmentID), strings.TrimSpace(req.RunnerInstanceID), strings.TrimSpace(req.Purpose)
	if !validIdentifier(enrollmentID) || !validIdentifier(instanceID) || (purpose != PurposeClaim && purpose != PurposeRenew) {
		return CreateChallengeResponse{}, ErrInvalidInput
	}
	nonce, err := randomToken("")
	if err != nil {
		return CreateChallengeResponse{}, err
	}
	now := s.now().UTC()
	ch := ChallengeRecord{
		ID: "rch_" + uuid.NewString(), EnrollmentID: enrollmentID, Purpose: purpose,
		Nonce: nonce, ExpiresAt: now.Add(ChallengeTTL), CreatedAt: now,
	}
	if err := s.store.CreateChallenge(ctx, ch, instanceID); err != nil {
		return CreateChallengeResponse{}, err
	}
	return CreateChallengeResponse{
		ChallengeID:    ch.ID,
		Nonce:          ch.Nonce,
		SigningPayload: SigningPayload(purpose, enrollmentID, instanceID, ch.Nonce),
		ExpiresAtMs:    ch.ExpiresAt.UnixMilli(),
	}, nil
}

func (s *Service) Claim(ctx context.Context, req ClaimRequest) (LeaseResponse, error) {
	if strings.TrimSpace(req.EnrollmentID) == "" || strings.TrimSpace(req.RunnerInstanceID) == "" ||
		strings.TrimSpace(req.ClaimCode) == "" || strings.TrimSpace(req.ChallengeID) == "" || strings.TrimSpace(req.Signature) == "" {
		return LeaseResponse{}, ErrInvalidInput
	}
	return s.consumeAndMint(ctx, PurposeClaim, req.EnrollmentID, req.RunnerInstanceID, req.ChallengeID, req.ClaimCode, req.Signature)
}

func (s *Service) Renew(ctx context.Context, req RenewRequest) (LeaseResponse, error) {
	if strings.TrimSpace(req.EnrollmentID) == "" || strings.TrimSpace(req.RunnerInstanceID) == "" ||
		strings.TrimSpace(req.ChallengeID) == "" || strings.TrimSpace(req.Signature) == "" {
		return LeaseResponse{}, ErrInvalidInput
	}
	return s.consumeAndMint(ctx, PurposeRenew, req.EnrollmentID, req.RunnerInstanceID, req.ChallengeID, "", req.Signature)
}

func (s *Service) consumeAndMint(ctx context.Context, purpose, enrollmentID, instanceID, challengeID, claimCode, rawSig string) (LeaseResponse, error) {
	if s == nil || s.store == nil {
		return LeaseResponse{}, ErrUnavailable
	}
	enrollmentID, instanceID, challengeID = strings.TrimSpace(enrollmentID), strings.TrimSpace(instanceID), strings.TrimSpace(challengeID)
	if !validIdentifier(enrollmentID) || !validIdentifier(instanceID) || !validIdentifier(challengeID) {
		return LeaseResponse{}, ErrUnauthorized
	}
	sig, err := decodeBase64Bytes(rawSig, ed25519.SignatureSize)
	if err != nil {
		return LeaseResponse{}, ErrUnauthorized
	}
	leaseToken, err := randomToken(LeaseTokenPrefix)
	if err != nil {
		return LeaseResponse{}, err
	}
	now := s.now().UTC()
	lease, err := s.store.ConsumeChallengeAndMintLease(ctx, ConsumeChallengeParams{
		EnrollmentID: enrollmentID, RunnerInstanceID: instanceID, ChallengeID: challengeID,
		Purpose: purpose, ClaimCode: strings.TrimSpace(claimCode), Signature: sig,
		LeaseTokenSHA256: sha256Hex(leaseToken), LeaseExpiresAt: now.Add(LeaseTTL), Now: now,
	})
	if err != nil {
		return LeaseResponse{}, err
	}
	if purpose == PurposeClaim {
		s.logger.InfoContext(ctx, "runner enrollment claimed", "enrollment_id", lease.EnrollmentID, "identity_generation", lease.IdentityGeneration)
	} else {
		s.logger.DebugContext(ctx, "runner lease renewed", "enrollment_id", lease.EnrollmentID, "identity_generation", lease.IdentityGeneration)
	}
	return LeaseResponse{
		EnrollmentID: lease.EnrollmentID, UserID: lease.UserID, OrganizationID: lease.RawOrganizationID,
		IdentityGeneration: lease.IdentityGeneration, LeaseToken: leaseToken, ExpiresAtMs: lease.ExpiresAt.UnixMilli(),
	}, nil
}

func (s *Service) VerifyLease(ctx context.Context, rawToken string) (Lease, error) {
	if s == nil || s.store == nil {
		return Lease{}, ErrUnavailable
	}
	token := strings.TrimSpace(rawToken)
	if !strings.HasPrefix(token, LeaseTokenPrefix) || len(token) <= len(LeaseTokenPrefix) || len(token) > 128 {
		return Lease{}, ErrUnauthorized
	}
	return s.store.FindActiveLease(ctx, sha256Hex(token), s.now().UTC())
}

func VerifyChallengeConsumption(enr EnrollmentRecord, ch ChallengeRecord, p ConsumeChallengeParams) error {
	if !enr.UserActive || subtle.ConstantTimeCompare([]byte(enr.RunnerInstanceID), []byte(p.RunnerInstanceID)) != 1 {
		return ErrUnauthorized
	}
	if enr.RevokedAt != nil {
		return ErrRevoked
	}
	if ch.EnrollmentID != p.EnrollmentID || ch.Purpose != p.Purpose {
		return ErrUnauthorized
	}
	if ch.ConsumedAt != nil {
		return ErrConflict
	}
	if !p.Now.Before(ch.ExpiresAt) {
		return ErrExpired
	}
	if p.Purpose == PurposeClaim {
		if enr.ClaimedAt != nil {
			return ErrConflict
		}
		if !p.Now.Before(enr.ClaimExpiresAt) {
			return ErrExpired
		}
		if enr.ClaimCodeSHA256 == nil || !strings.HasPrefix(p.ClaimCode, ClaimCodePrefix) ||
			subtle.ConstantTimeCompare([]byte(sha256Hex(p.ClaimCode)), []byte(*enr.ClaimCodeSHA256)) != 1 {
			return ErrUnauthorized
		}
	} else if enr.ClaimedAt == nil {
		return ErrUnauthorized
	}
	payload := SigningPayload(p.Purpose, p.EnrollmentID, enr.RunnerInstanceID, ch.Nonce)
	if len(enr.PublicKey) != ed25519.PublicKeySize || len(p.Signature) != ed25519.SignatureSize ||
		!ed25519.Verify(ed25519.PublicKey(enr.PublicKey), []byte(payload), p.Signature) {
		return ErrUnauthorized
	}
	return nil
}

func randomToken(prefix string) (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return prefix + base64.RawURLEncoding.EncodeToString(raw[:]), nil
}
