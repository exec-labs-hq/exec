package realtime

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The minter must forward the server key upstream but return only the ephemeral
// secret. This is the security core of T12: no long-lived key reaches the client.
func TestMintForwardsServerKeyUpstreamAndReturnsOnlyEphemeral(t *testing.T) {
	var gotAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		body, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(body), "gpt-realtime") {
			t.Errorf("model not sent upstream: %s", body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"value":"ek_ephemeral_abc","expires_at":1893456000}`))
	}))
	defer upstream.Close()

	m := &Minter{APIKey: "sk-server-secret", Model: "gpt-realtime", Voice: "ash", URL: upstream.URL, HTTP: upstream.Client()}
	secret, err := m.Mint(context.Background(), "gpt-realtime", "ash")
	if err != nil {
		t.Fatalf("mint: %v", err)
	}
	if gotAuth != "Bearer sk-server-secret" {
		t.Fatalf("server key not used upstream: %q", gotAuth)
	}
	if secret.Value != "ek_ephemeral_abc" {
		t.Fatalf("wrong ephemeral secret: %q", secret.Value)
	}
	// The returned payload must never carry the server key.
	blob, _ := json.Marshal(secret)
	if strings.Contains(string(blob), "sk-server-secret") {
		t.Fatalf("server key leaked to client payload: %s", blob)
	}
}

func TestMintUnconfiguredIsAnError(t *testing.T) {
	m := &Minter{}
	if _, err := m.Mint(context.Background(), "", ""); err == nil {
		t.Fatal("expected error when API key is unset")
	}
}

func TestMintUpstreamFailureIsSurfacedGenerically(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"error":{"message":"secret sensitive upstream detail"}}`))
	}))
	defer upstream.Close()
	m := &Minter{APIKey: "sk-x", Model: "gpt-realtime", URL: upstream.URL, HTTP: upstream.Client()}
	_, err := m.Mint(context.Background(), "gpt-realtime", "")
	if err == nil {
		t.Fatal("expected upstream failure to error")
	}
	if strings.Contains(err.Error(), "sensitive upstream detail") {
		t.Fatalf("upstream body leaked into error: %v", err)
	}
}

func TestMintUsesAnAllowedProfileWithoutTrustingArbitraryModels(t *testing.T) {
	var body string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		body = string(raw)
		_, _ = w.Write([]byte(`{"value":"ek_profile","expires_at":1893456000}`))
	}))
	defer upstream.Close()
	m := &Minter{
		APIKey: "sk-x", Model: "gpt-realtime", Voice: "ash",
		AllowedModels: []string{"gpt-realtime", "gpt-realtime-mini"},
		AllowedVoices: []string{"ash", "marin"},
		URL:           upstream.URL, HTTP: upstream.Client(),
	}
	secret, err := m.Mint(context.Background(), "gpt-realtime-mini", "marin")
	if err != nil {
		t.Fatalf("mint allowed profile: %v", err)
	}
	if secret.Model != "gpt-realtime-mini" || secret.Voice != "marin" {
		t.Fatalf("wrong resolved profile: %+v", secret)
	}
	if !strings.Contains(body, "gpt-realtime-mini") {
		t.Fatalf("requested model not sent upstream: %s", body)
	}
	if _, err := m.Mint(context.Background(), "unapproved-model", "marin"); err == nil {
		t.Fatal("unapproved model minted a billable provider secret")
	}
}
