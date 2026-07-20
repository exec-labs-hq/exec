package auth

import (
	"net/http/httptest"
	"testing"
	"time"
)

func TestFlowCookieRoundTripAndTamper(t *testing.T) {
	cookies := NewFlowCookies(string(make([]byte, 32)), string(make([]byte, 32)), true)
	now := time.Date(2026, 7, 19, 0, 0, 0, 0, time.UTC)
	cookies.now = func() time.Time { return now }
	flow := Flow{Version: 1, State: "state", Verifier: "verifier", Nonce: "nonce", ExpiresAt: now.Add(time.Minute)}
	w := httptest.NewRecorder()
	if err := cookies.Set(w, flow); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("GET", "https://api.test/callback", nil)
	r.AddCookie(w.Result().Cookies()[0])
	got, err := cookies.Read(r)
	if err != nil || got.State != flow.State {
		t.Fatalf("read=%+v err=%v", got, err)
	}
	c := w.Result().Cookies()[0]
	c.Value += "x"
	r = httptest.NewRequest("GET", "https://api.test/callback", nil)
	r.AddCookie(c)
	if _, err = cookies.Read(r); err == nil {
		t.Fatal("tampered cookie accepted")
	}
}
func TestFlowCookieExpires(t *testing.T) {
	cookies := NewFlowCookies(string(make([]byte, 32)), string(make([]byte, 32)), false)
	now := time.Now()
	cookies.now = func() time.Time { return now }
	w := httptest.NewRecorder()
	_ = cookies.Set(w, Flow{Version: 1, State: "s", Verifier: "v", Nonce: "n", ExpiresAt: now})
	r := httptest.NewRequest("GET", "http://api.test/callback", nil)
	r.AddCookie(w.Result().Cookies()[0])
	if _, err := cookies.Read(r); err == nil {
		t.Fatal("expired cookie accepted")
	}
}
