// Package runners implements bring-your-own SSH runner enrollment,
// Ed25519 proof-of-possession claim/renewal, and short-lived lease verification.
package runners

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
)

const (
	ClaimCodePrefix  = "exec_rc_"
	LeaseTokenPrefix = "exec_rl_"
	PopPayloadPrefix = "exec-runner-pop-v1"

	PurposeClaim = "claim"
	PurposeRenew = "renew"

	ClaimTTL     = 5 * time.Minute
	ChallengeTTL = 60 * time.Second
	LeaseTTL     = 5 * time.Minute
)

var (
	ErrInvalidInput = errors.New("invalid runner input")
	ErrUnauthorized = errors.New("runner unauthorized")
	ErrExpired      = fmt.Errorf("%w: expired", ErrUnauthorized)
	ErrRevoked      = fmt.Errorf("%w: revoked", ErrUnauthorized)
	ErrConflict     = fmt.Errorf("%w: conflict", ErrUnauthorized)
	ErrNotFound     = errors.New("runner enrollment not found")
	ErrUnavailable  = errors.New("runner store unavailable")

	validIdentifierPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)
)

// SigningPayload returns the canonical Ed25519 proof-of-possession message.
func SigningPayload(purpose, enrollmentID, runnerInstanceID, nonce string) string {
	return PopPayloadPrefix + ":" + purpose + ":" + enrollmentID + ":" + runnerInstanceID + ":" + nonce
}

type CreateEnrollmentParams struct {
	ID, UserID, HostID, RunnerInstanceID string
	OrganizationID                       *string
	PublicKey                            []byte
	KeyFingerprint                       string
	BootstrapChallengeSHA256             string
	ClaimCodeSHA256                      string
	ClaimExpiresAt, Now                  time.Time
}

type EnrollmentRecord struct {
	ID, UserID, HostID, RunnerInstanceID string
	OrganizationID                       *string
	PublicKey                            []byte
	KeyFingerprint                       string
	ClaimCodeSHA256                      *string
	ClaimExpiresAt                       time.Time
	ClaimedAt, RevokedAt                 *time.Time
	IdentityGeneration                   int64
	UserActive                           bool
}

type ChallengeRecord struct {
	ID, EnrollmentID, Purpose, Nonce string
	ExpiresAt, CreatedAt             time.Time
	ConsumedAt                       *time.Time
}

type ConsumeChallengeParams struct {
	EnrollmentID, RunnerInstanceID, ChallengeID string
	Purpose, ClaimCode                          string
	Signature                                   []byte
	LeaseTokenSHA256                            string
	LeaseExpiresAt, Now                         time.Time
}

// Lease represents a verified, active runner lease.
type Lease struct {
	EnrollmentID, UserID, OrganizationID string
	RawOrganizationID                    *string
	IdentityGeneration                   int64
	ExpiresAt                            time.Time
}

type CreateEnrollmentRequest struct {
	HostID             string `json:"hostId"`
	RunnerInstanceID   string `json:"runnerInstanceId"`
	PublicKey          string `json:"publicKey"`
	BootstrapChallenge string `json:"bootstrapChallenge"`
}

type CreateEnrollmentResponse struct {
	EnrollmentID       string `json:"enrollmentId"`
	ClaimCode          string `json:"claimCode"`
	ClaimExpiresAtMs   int64  `json:"claimExpiresAtMs"`
	IdentityGeneration int64  `json:"identityGeneration"`
	KeyFingerprint     string `json:"keyFingerprint"`
}

type EnrollmentSummary struct {
	EnrollmentID       string  `json:"enrollmentId"`
	HostID             string  `json:"hostId"`
	RunnerInstanceID   string  `json:"runnerInstanceId"`
	OrganizationID     *string `json:"organizationId"`
	KeyFingerprint     string  `json:"keyFingerprint"`
	IdentityGeneration int64   `json:"identityGeneration"`
	ClaimExpiresAtMs   int64   `json:"claimExpiresAtMs"`
	ClaimedAtMs        *int64  `json:"claimedAtMs"`
	LeaseExpiresAtMs   *int64  `json:"leaseExpiresAtMs"`
	RevokedAtMs        *int64  `json:"revokedAtMs"`
	RevokeReason       *string `json:"revokeReason"`
	CreatedAtMs        int64   `json:"createdAtMs"`
	UpdatedAtMs        int64   `json:"updatedAtMs"`
}

type ListEnrollmentsResponse struct {
	Enrollments []EnrollmentSummary `json:"enrollments"`
}

type RevokeEnrollmentRequest struct {
	Reason *string `json:"reason"`
}

type RevokeEnrollmentResponse struct {
	EnrollmentID string `json:"enrollmentId"`
	Revoked      bool   `json:"revoked"`
	RevokedAtMs  int64  `json:"revokedAtMs"`
}

type CreateChallengeRequest struct {
	EnrollmentID     string `json:"enrollmentId"`
	RunnerInstanceID string `json:"runnerInstanceId"`
	Purpose          string `json:"purpose"`
}

type CreateChallengeResponse struct {
	ChallengeID    string `json:"challengeId"`
	Nonce          string `json:"nonce"`
	SigningPayload string `json:"signingPayload"`
	ExpiresAtMs    int64  `json:"expiresAtMs"`
}

type ClaimRequest struct {
	EnrollmentID     string `json:"enrollmentId"`
	RunnerInstanceID string `json:"runnerInstanceId"`
	ClaimCode        string `json:"claimCode"`
	ChallengeID      string `json:"challengeId"`
	Signature        string `json:"signature"`
}

type RenewRequest struct {
	EnrollmentID     string `json:"enrollmentId"`
	RunnerInstanceID string `json:"runnerInstanceId"`
	ChallengeID      string `json:"challengeId"`
	Signature        string `json:"signature"`
}

type LeaseResponse struct {
	EnrollmentID       string  `json:"enrollmentId"`
	UserID             string  `json:"userId"`
	OrganizationID     *string `json:"organizationId"`
	IdentityGeneration int64   `json:"identityGeneration"`
	LeaseToken         string  `json:"leaseToken"`
	ExpiresAtMs        int64   `json:"expiresAtMs"`
}

type StatusResponse struct {
	Active             bool    `json:"active"`
	EnrollmentID       string  `json:"enrollmentId"`
	UserID             string  `json:"userId"`
	OrganizationID     *string `json:"organizationId"`
	IdentityGeneration int64   `json:"identityGeneration"`
	ExpiresAtMs        int64   `json:"expiresAtMs"`
}

func validIdentifier(s string) bool {
	return validIdentifierPattern.MatchString(s) && !strings.HasPrefix(s, ClaimCodePrefix) && !strings.HasPrefix(s, LeaseTokenPrefix)
}

func decodeBase64Bytes(raw string, wantLen int) ([]byte, error) {
	s := strings.TrimSpace(raw)
	if s == "" || len(s) > wantLen*2+8 {
		return nil, ErrInvalidInput
	}
	enc := base64.RawStdEncoding
	switch {
	case strings.ContainsAny(s, "-_") && strings.Contains(s, "="):
		enc = base64.URLEncoding
	case strings.ContainsAny(s, "-_"):
		enc = base64.RawURLEncoding
	case strings.Contains(s, "="):
		enc = base64.StdEncoding
	}
	b, err := enc.DecodeString(s)
	if err != nil || len(b) != wantLen {
		return nil, ErrInvalidInput
	}
	return b, nil
}

func sha256Hex(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func keyFingerprint(pubKey []byte) string {
	sum := sha256.Sum256(pubKey)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(sum[:])
}

func buildLease(id, userID string, orgID *string, gen int64, expiresAt time.Time) Lease {
	var org string
	var clonedOrg *string
	if orgID != nil && *orgID != "" {
		v := *orgID
		org = v
		clonedOrg = &v
	}
	return Lease{
		EnrollmentID: id, UserID: userID, OrganizationID: org,
		RawOrganizationID: clonedOrg, IdentityGeneration: gen, ExpiresAt: expiresAt,
	}
}

func timeToMillisPtr(t *time.Time) *int64 {
	if t == nil {
		return nil
	}
	ms := t.UnixMilli()
	return &ms
}
