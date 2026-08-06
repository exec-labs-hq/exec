package http

import (
	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/realtime"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRealtimeClientSecretRequiresAuth(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"value":"ek_x","expires_at":1893456000}`))
	}))
	defer upstream.Close()
	dep := Dependencies{Authenticate: testAuthentication, Realtime: &handlers.Realtime{Minter: &realtime.Minter{
		APIKey: "sk-x", Model: "gpt-realtime", URL: upstream.URL, HTTP: upstream.Client(),
	}}}
	router := NewRouter(dep)

	// No bearer token: the endpoint must not mint a secret.
	req := httptest.NewRequest(http.MethodPost, "/v1/realtime/client_secret", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "ek_x") {
		t.Fatalf("secret minted for unauthenticated caller: %s", rec.Body.String())
	}
}

func TestRealtimeClientSecretReturnsEphemeralForAuthedCaller(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"value":"ek_ephemeral","expires_at":1893456000}`))
	}))
	defer upstream.Close()
	router := NewRouter(Dependencies{Authenticate: testAuthentication, Realtime: &handlers.Realtime{Minter: &realtime.Minter{
		APIKey: "sk-server", Model: "gpt-realtime", Voice: "ash", URL: upstream.URL, HTTP: upstream.Client(),
	}}})

	req := httptest.NewRequest(http.MethodPost, "/v1/realtime/client_secret", nil)
	authorizeTestRequest(req)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, "ek_ephemeral") {
		t.Fatalf("missing ephemeral secret: %s", body)
	}
	if strings.Contains(body, "sk-server") {
		t.Fatalf("server key leaked to client: %s", body)
	}
}
