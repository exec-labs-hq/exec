package auth

import (
	"context"
	"crypto/subtle"
	"errors"
	"github.com/google/uuid"
	"github.com/exec/api/internal/users"
	"strings"
	"time"
)

var (
	ErrInvalidLoginCode = errors.New("invalid login code")
	ErrInvalidRefresh   = errors.New("invalid refresh token")
	ErrRefreshExpired   = errors.New("refresh expired")
	ErrAbsoluteExpired  = errors.New("session absolute expired")
)

type TokenPair struct {
	AccessToken              string     `json:"access_token"`
	RefreshToken             string     `json:"refresh_token"`
	ExpiresIn                int64      `json:"expires_in"`
	RefreshExpiresAt         time.Time  `json:"refresh_expires_at"`
	AbsoluteSessionExpiresAt time.Time  `json:"absolute_session_expires_at"`
	User                     users.User `json:"user"`
}
type SessionService struct {
	repo                           *Repository
	users                          *users.Repository
	access                         *AccessTokens
	refreshTTL, absoluteTTL, grace time.Duration
	now                            func() time.Time
}

func NewSessionService(r *Repository, u *users.Repository, a *AccessTokens, refresh, absolute time.Duration) *SessionService {
	return &SessionService{repo: r, users: u, access: a, refreshTTL: refresh, absoluteTTL: absolute, grace: 30 * time.Second, now: time.Now}
}
func (s *SessionService) Exchange(ctx context.Context, code, deviceID, deviceName string) (TokenPair, error) {
	if len(code) > 128 || code == "" {
		return TokenPair{}, ErrInvalidLoginCode
	}
	tx, e := s.repo.Begin(ctx)
	if e != nil {
		return TokenPair{}, e
	}
	defer tx.Rollback(ctx)
	now := s.now().UTC()
	uid, e := s.repo.ConsumeLoginCode(ctx, tx, HashSecret(code), now)
	if e != nil {
		return TokenPair{}, ErrInvalidLoginCode
	}
	u, e := s.users.GetActiveByIDWith(ctx, tx, uid)
	if e != nil {
		return TokenPair{}, e
	}
	sid := uuid.New()
	secret, e := RandomSecret()
	if e != nil {
		return TokenPair{}, e
	}
	absolute := now.Add(s.absoluteTTL)
	refreshExp := minTime(now.Add(s.refreshTTL), absolute)
	e = s.repo.CreateSession(ctx, tx, Session{ID: sid, UserID: uid, RefreshTokenHash: HashSecret(secret), DeviceID: bounded(deviceID, 128), DeviceName: bounded(deviceName, 128), RefreshExpiresAt: refreshExp, AbsoluteExpiresAt: absolute, CreatedAt: now})
	if e != nil {
		return TokenPair{}, e
	}
	if e = tx.Commit(ctx); e != nil {
		return TokenPair{}, e
	}
	return s.pair(u, sid, secret, refreshExp, absolute)
}
func (s *SessionService) Refresh(ctx context.Context, raw string) (TokenPair, error) {
	sid, secret, e := parseRefresh(raw)
	if e != nil {
		return TokenPair{}, ErrInvalidRefresh
	}
	tx, e := s.repo.Begin(ctx)
	if e != nil {
		return TokenPair{}, e
	}
	defer tx.Rollback(ctx)
	now := s.now().UTC()
	sess, e := s.repo.GetSessionForUpdate(ctx, tx, sid)
	if e != nil {
		return TokenPair{}, ErrInvalidRefresh
	}
	if sess.RevokedAt != nil {
		return TokenPair{}, ErrInvalidRefresh
	}
	if !now.Before(sess.AbsoluteExpiresAt) {
		return TokenPair{}, ErrAbsoluteExpired
	}
	if !now.Before(sess.RefreshExpiresAt) {
		return TokenPair{}, ErrRefreshExpired
	}
	hash := HashSecret(secret)
	current := subtle.ConstantTimeCompare(hash, sess.RefreshTokenHash) == 1
	previous := sess.PreviousRefreshValidUntil != nil && now.Before(*sess.PreviousRefreshValidUntil) && subtle.ConstantTimeCompare(hash, sess.PreviousRefreshTokenHash) == 1
	if !current && !previous {
		_ = s.repo.RevokeSessionWith(ctx, tx, sid, now)
		_ = tx.Commit(ctx)
		return TokenPair{}, ErrInvalidRefresh
	}
	next, e := RandomSecret()
	if e != nil {
		return TokenPair{}, e
	}
	refreshExp := minTime(now.Add(s.refreshTTL), sess.AbsoluteExpiresAt)
	if e = s.repo.RotateSession(ctx, tx, sid, HashSecret(next), sess.RefreshTokenHash, now.Add(s.grace), refreshExp, now); e != nil {
		return TokenPair{}, e
	}
	u, e := s.users.GetActiveByIDWith(ctx, tx, sess.UserID)
	if e != nil {
		return TokenPair{}, e
	}
	if e = tx.Commit(ctx); e != nil {
		return TokenPair{}, e
	}
	return s.pair(u, sid, next, refreshExp, sess.AbsoluteExpiresAt)
}
func (s *SessionService) Logout(ctx context.Context, sid uuid.UUID) error {
	return s.repo.RevokeSession(ctx, sid, s.now().UTC())
}
func (s *SessionService) pair(u users.User, sid uuid.UUID, secret string, refresh, absolute time.Time) (TokenPair, error) {
	token, exp, e := s.access.Issue(u.ID, sid, absolute)
	if e != nil {
		return TokenPair{}, e
	}
	return TokenPair{AccessToken: token, RefreshToken: sid.String() + "." + secret, ExpiresIn: int64(exp.Sub(s.now().UTC()).Seconds()), RefreshExpiresAt: refresh, AbsoluteSessionExpiresAt: absolute, User: u}, nil
}
func parseRefresh(v string) (uuid.UUID, string, error) {
	a, b, ok := strings.Cut(v, ".")
	if !ok || len(b) < 40 || len(v) > 128 {
		return uuid.Nil, "", ErrInvalidRefresh
	}
	id, e := uuid.Parse(a)
	return id, b, e
}
func minTime(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
func bounded(v string, n int) string {
	if len(v) > n {
		return v[:n]
	}
	return v
}
