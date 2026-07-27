package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/exec/api/internal/users"
)

var ErrIdentityRejected = errors.New("identity rejected")

type LoginService struct {
	auth   *Repository
	users  *users.Repository
	google GoogleClient
	now    func() time.Time
}

func NewLoginService(a *Repository, u *users.Repository, g GoogleClient) *LoginService {
	return &LoginService{auth: a, users: u, google: g, now: time.Now}
}
func (s *LoginService) NewFlow() (Flow, string, error) {
	state, e := RandomSecret()
	if e != nil {
		return Flow{}, "", e
	}
	verifier, e := RandomSecret()
	if e != nil {
		return Flow{}, "", e
	}
	nonce, e := RandomSecret()
	if e != nil {
		return Flow{}, "", e
	}
	h := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(h[:])
	now := s.now().UTC()
	return Flow{Version: 1, State: state, Verifier: verifier, Nonce: nonce, ExpiresAt: now.Add(10 * time.Minute)}, s.google.AuthURL(state, challenge, nonce), nil
}
func (s *LoginService) ExchangeGoogle(ctx context.Context, code string, flow Flow) (string, error) {
	claims, err := s.google.Exchange(ctx, code, flow.Verifier, flow.Nonce)
	if err != nil {
		return "", ErrIdentityRejected
	}
	return s.complete(ctx, claims)
}
func (s *LoginService) complete(ctx context.Context, c GoogleClaims) (string, error) {
	tx, err := s.auth.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	now := s.now().UTC()
	// Missing rows cannot be SELECT FOR UPDATE locked. Serialize first-login for
	// this immutable provider identity so concurrent callbacks cannot create two
	// candidate users before the unique identity constraint chooses a winner.
	identityKey := "google|" + c.Issuer + "|" + c.Subject
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, identityKey); err != nil {
		return "", err
	}
	identity, err := s.auth.FindIdentityForUpdate(ctx, tx, "google", c.Issuer, c.Subject)
	var user users.User
	if err == nil {
		if _, err = s.users.GetActiveByIDWith(ctx, tx, identity.UserID); err != nil {
			return "", ErrIdentityRejected
		}
		user, err = s.users.UpdateProviderOwned(ctx, tx, identity.UserID, users.ProviderProfile{Email: c.Email, EmailVerified: c.EmailVerified, GivenName: c.GivenName, FamilyName: c.FamilyName, AvatarURL: c.Picture}, now)
	} else if errors.Is(err, ErrNotFound) {
		user, err = s.users.Create(ctx, tx, users.CreateParams{ID: uuid.New(), Email: strings.ToLower(c.Email), EmailVerified: true, DisplayName: c.Name, GivenName: c.GivenName, FamilyName: c.FamilyName, AvatarURL: c.Picture, Locale: c.Locale}, now)
		if err == nil {
			err = s.auth.CreateIdentity(ctx, tx, Identity{ID: uuid.New(), UserID: user.ID, Provider: "google", Issuer: c.Issuer, ProviderSubject: c.Subject, ProviderEmail: strings.ToLower(c.Email), CreatedAt: now})
		}
	}
	if err != nil {
		return "", err
	}
	code, err := RandomSecret()
	if err != nil {
		return "", err
	}
	if err = s.auth.CreateLoginCode(ctx, tx, LoginCode{ID: uuid.New(), UserID: user.ID, CodeHash: HashSecret(code), ExpiresAt: now.Add(time.Minute), CreatedAt: now}); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	return code, nil
}
