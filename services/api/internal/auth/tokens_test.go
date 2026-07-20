package auth

import (
	"errors"
	"github.com/google/uuid"
	"testing"
	"time"
)

func TestAccessTokenIssueVerifyAndExpiry(t *testing.T) {
	now := time.Date(2026, 7, 19, 0, 0, 0, 0, time.UTC)
	tokens := NewAccessTokens("01234567890123456789012345678901", 15*time.Minute)
	tokens.now = func() time.Time { return now }
	uid, sid := uuid.New(), uuid.New()
	raw, exp, e := tokens.Issue(uid, sid, now.Add(5*time.Minute))
	if e != nil || !exp.Equal(now.Add(5*time.Minute)) {
		t.Fatalf("issue exp=%v err=%v", exp, e)
	}
	p, e := tokens.Verify(raw)
	if e != nil || p.UserID != uid || p.SessionID != sid {
		t.Fatalf("verify=%+v err=%v", p, e)
	}
	tokens.now = func() time.Time { return now.Add(6 * time.Minute) }
	if _, e = tokens.Verify(raw); !errors.Is(e, ErrTokenExpired) {
		t.Fatalf("expiry error=%v", e)
	}
}
func TestAccessTokenRejectsWrongAudience(t *testing.T) {
	now := time.Now()
	a := NewAccessTokens("01234567890123456789012345678901", time.Minute)
	a.now = func() time.Time { return now }
	raw, _, _ := a.Issue(uuid.New(), uuid.New(), now.Add(time.Hour))
	b := NewAccessTokens("01234567890123456789012345678901", time.Minute)
	b.audience = "other"
	b.now = a.now
	if _, e := b.Verify(raw); e == nil {
		t.Fatal("wrong audience accepted")
	}
}
