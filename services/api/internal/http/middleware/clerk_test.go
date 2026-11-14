package middleware

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/clerk/clerk-sdk-go/v2"
	clerkhttp "github.com/clerk/clerk-sdk-go/v2/http"
	"github.com/clerk/clerk-sdk-go/v2/jwks"
	"github.com/exec/api/internal/http/requestctx"
	"github.com/go-jose/go-jose/v3"
	"github.com/go-jose/go-jose/v3/jwt"
)

type recordingUserMirror struct {
	users []string
	err   error
}

func (m *recordingUserMirror) UpsertFromClaims(_ context.Context, userID string) error {
	m.users = append(m.users, userID)
	return m.err
}

func TestRequireClerkVerifiesSessionJWT(t *testing.T) {
	t.Parallel()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	// The SDK caches verification keys process-wide by key id, so each run needs its own id: a fixed
	// one makes a second run in the same process (-count=2) verify against the first run's key.
	kid := "middleware-test-key-" + base64.RawURLEncoding.EncodeToString(key.N.Bytes()[:8])
	webKey := jose.JSONWebKey{Key: key.Public(), KeyID: kid, Algorithm: string(jose.RS256), Use: "sig"}
	jwksBody, err := json.Marshal(jose.JSONWebKeySet{Keys: []jose.JSONWebKey{webKey}})
	if err != nil {
		t.Fatal(err)
	}
	jwksURL := "https://clerk.test"
	config := &clerk.ClientConfig{BackendConfig: clerk.BackendConfig{
		URL: &jwksURL,
		HTTPClient: &http.Client{Transport: roundTripFunc(func(request *http.Request) (*http.Response, error) {
			if request.URL.Path != "/jwks" {
				t.Fatalf("unexpected Clerk SDK request path %q", request.URL.Path)
			}
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(bytes.NewReader(jwksBody)),
				Request:    request,
			}, nil
		})},
	}}
	authenticate := requireClerk(
		clerkhttp.JWKSClient(jwks.NewClient(config)),
		clerkhttp.AuthorizedPartyMatches("tauri://localhost"),
	)
	handler := authenticate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		userID, ok := ClerkUserID(r)
		if !ok || userID != "user_test123" {
			t.Fatalf("verified subject = %q, %v", userID, ok)
		}
		w.WriteHeader(http.StatusNoContent)
	}))

	now := time.Now().UTC()
	validClaims := map[string]any{
		"sub": "user_test123", "sid": "sess_test123", "iss": "https://clerk.test",
		"azp": "tauri://localhost", "iat": now.Unix(), "nbf": now.Add(-time.Second).Unix(), "exp": now.Add(time.Minute).Unix(),
	}
	valid := signClerkToken(t, key, kid, validClaims)
	wrongKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name, authorization string
		wantStatus          int
	}{
		{name: "valid", authorization: "Bearer " + valid, wantStatus: http.StatusNoContent},
		{name: "missing", wantStatus: http.StatusUnauthorized},
		{name: "malformed", authorization: "Bearer not-a-jwt", wantStatus: http.StatusUnauthorized},
		{name: "expired", authorization: "Bearer " + signClerkToken(t, key, kid, withClaim(validClaims, "exp", now.Add(-time.Minute).Unix())), wantStatus: http.StatusUnauthorized},
		{name: "wrong issuer", authorization: "Bearer " + signClerkToken(t, key, kid, withClaim(validClaims, "iss", "https://example.com")), wantStatus: http.StatusUnauthorized},
		{name: "wrong key", authorization: "Bearer " + signClerkToken(t, wrongKey, kid, validClaims), wantStatus: http.StatusUnauthorized},
		{name: "wrong authorized party", authorization: "Bearer " + signClerkToken(t, key, kid, withClaim(validClaims, "azp", "https://untrusted.example")), wantStatus: http.StatusUnauthorized},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			request := httptest.NewRequest(http.MethodGet, "/protected", nil)
			request = request.WithContext(requestctx.WithID(request.Context(), "request_test123"))
			if test.authorization != "" {
				request.Header.Set("Authorization", test.authorization)
			}
			handler.ServeHTTP(recorder, request)
			if recorder.Code != test.wantStatus {
				t.Fatalf("status = %d, want %d; body=%s", recorder.Code, test.wantStatus, recorder.Body.String())
			}
			if test.wantStatus == http.StatusUnauthorized && !bytes.Contains(recorder.Body.Bytes(), []byte(`"request_id":"request_test123"`)) {
				t.Fatalf("unauthorized response missing request id: %s", recorder.Body.String())
			}
		})
	}
}

func TestRequireClerkRepairsUserMirrorWithoutBlockingAuthenticatedRequests(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name      string
		mirrorErr error
	}{
		{name: "upsert succeeds"},
		{name: "upsert fails open", mirrorErr: errors.New("database unavailable")},
	} {
		t.Run(test.name, func(t *testing.T) {
			mirror := &recordingUserMirror{err: test.mirrorErr}
			handler := withVerifiedClerkClaims(mirror, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			}))
			claims := &clerk.SessionClaims{RegisteredClaims: clerk.RegisteredClaims{Subject: "user_test123"}}
			request := httptest.NewRequest(http.MethodGet, "/protected", nil)
			request = request.WithContext(clerk.ContextWithSessionClaims(request.Context(), claims))
			recorder := httptest.NewRecorder()

			handler.ServeHTTP(recorder, request)

			if recorder.Code != http.StatusNoContent {
				t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNoContent)
			}
			if len(mirror.users) != 1 || mirror.users[0] != "user_test123" {
				t.Fatalf("mirrored users = %#v", mirror.users)
			}
		})
	}
}

func TestWithVerifiedClerkClaimsExtractsV2Organization(t *testing.T) {
	t.Parallel()

	var captured AuthContext
	handler := withVerifiedClerkClaims(nil, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth, ok := Auth(r)
		if !ok {
			t.Fatal("auth context missing")
		}
		captured = auth
		w.WriteHeader(http.StatusNoContent)
	}))

	v2Payload := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"user_test123","sid":"sess_123","v":2,"o":{"id":"org_acme","rol":"admin","slg":"acme"}}`))
	token := "header." + v2Payload + ".sig"

	claims := &clerk.SessionClaims{
		RegisteredClaims: clerk.RegisteredClaims{Subject: "user_test123"},
		Claims: clerk.Claims{
			SessionID: "sess_123",
		},
	}
	request := httptest.NewRequest(http.MethodGet, "/protected", nil)
	request.Header.Set("Authorization", "Bearer "+token)
	request = request.WithContext(clerk.ContextWithSessionClaims(request.Context(), claims))
	recorder := httptest.NewRecorder()

	handler.ServeHTTP(recorder, request)

	if recorder.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want %d", recorder.Code, http.StatusNoContent)
	}
	if captured.ActiveOrganizationID != "org_acme" {
		t.Errorf("ActiveOrganizationID = %q, want %q", captured.ActiveOrganizationID, "org_acme")
	}
	if captured.ActiveOrganizationRole != "org:admin" {
		t.Errorf("ActiveOrganizationRole = %q, want %q", captured.ActiveOrganizationRole, "org:admin")
	}
	if captured.ActiveOrganizationSlug != "acme" {
		t.Errorf("ActiveOrganizationSlug = %q, want %q", captured.ActiveOrganizationSlug, "acme")
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return f(request)
}

func signClerkToken(t *testing.T, key *rsa.PrivateKey, kid string, claims map[string]any) string {
	t.Helper()
	options := (&jose.SignerOptions{}).WithType("JWT").WithHeader("kid", kid)
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.RS256, Key: key}, options)
	if err != nil {
		t.Fatal(err)
	}
	token, err := jwt.Signed(signer).Claims(claims).CompactSerialize()
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func withClaim(claims map[string]any, key string, value any) map[string]any {
	copy := make(map[string]any, len(claims))
	for claim, current := range claims {
		copy[claim] = current
	}
	copy[key] = value
	return copy
}
