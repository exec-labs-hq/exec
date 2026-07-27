package auth

import (
	"errors"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

var ErrTokenExpired = errors.New("access token expired")

type Principal struct{ UserID, SessionID uuid.UUID }
type AccessTokens struct {
	secret           []byte
	issuer, audience string
	ttl              time.Duration
	now              func() time.Time
}
type claims struct {
	SessionID string `json:"sid"`
	jwt.RegisteredClaims
}

func NewAccessTokens(secret string, ttl time.Duration) *AccessTokens {
	return &AccessTokens{secret: []byte(secret), issuer: "exec-api", audience: "exec-desktop", ttl: ttl, now: time.Now}
}
func (t *AccessTokens) Issue(userID, sessionID uuid.UUID, absolute time.Time) (string, time.Time, error) {
	now := t.now().UTC()
	exp := now.Add(t.ttl)
	if exp.After(absolute) {
		exp = absolute
	}
	c := claims{SessionID: sessionID.String(), RegisteredClaims: jwt.RegisteredClaims{Issuer: t.issuer, Audience: jwt.ClaimStrings{t.audience}, Subject: userID.String(), IssuedAt: jwt.NewNumericDate(now), ExpiresAt: jwt.NewNumericDate(exp)}}
	s, err := jwt.NewWithClaims(jwt.SigningMethodHS256, c).SignedString(t.secret)
	return s, exp, err
}
func (t *AccessTokens) Verify(raw string) (Principal, error) {
	var c claims
	tok, err := jwt.ParseWithClaims(raw, &c, func(token *jwt.Token) (any, error) {
		if token.Method.Alg() != jwt.SigningMethodHS256.Alg() {
			return nil, errors.New("wrong algorithm")
		}
		return t.secret, nil
	}, jwt.WithIssuer(t.issuer), jwt.WithAudience(t.audience), jwt.WithExpirationRequired(), jwt.WithValidMethods([]string{"HS256"}), jwt.WithTimeFunc(t.now))
	if errors.Is(err, jwt.ErrTokenExpired) {
		return Principal{}, ErrTokenExpired
	}
	if err != nil || !tok.Valid {
		return Principal{}, errors.New("invalid access token")
	}
	uid, e1 := uuid.Parse(c.Subject)
	sid, e2 := uuid.Parse(c.SessionID)
	if e1 != nil || e2 != nil {
		return Principal{}, errors.New("invalid access token claims")
	}
	return Principal{UserID: uid, SessionID: sid}, nil
}
