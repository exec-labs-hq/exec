// Package realtime mints ephemeral OpenAI realtime client secrets.
//
// Feature: 2026-07-27-realtime-voice-host (T12).
// Decision: planning/decisions/2026-07-27-realtime-voice-host-seam.md, item 9.
//
// The sidecar cannot hold the OpenAI API key: it runs on the user's machine.
// This mints a short-lived client secret using the server-held key and returns
// only that secret. This is OpenAI's intended pattern for exactly this
// topology, not a workaround. Realtime audio is not proxied through the API,
// because that would put an audio-rate hot path inside the billing gateway and
// double the latency budget; usage is metered from the session's own events.
package realtime

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

const upstreamURL = "https://api.openai.com/v1/realtime/client_secrets"

// Doer is the slice of *http.Client the minter uses. Injected in tests.
type Doer interface {
	Do(*http.Request) (*http.Response, error)
}

// Minter creates ephemeral client secrets. The API key never leaves this
// process; only the minted secret is returned to the caller.
type Minter struct {
	APIKey        string
	Model         string
	Voice         string
	AllowedModels []string
	AllowedVoices []string
	HTTP          Doer
	// URL is the upstream endpoint, overridable in tests. Empty means OpenAI.
	URL string
}

// Secret is what the client receives: the ephemeral value and its expiry. It
// deliberately does not carry the server key or any other credential.
type Secret struct {
	Value     string    `json:"value"`
	ExpiresAt time.Time `json:"expires_at"`
	Model     string    `json:"model"`
	Voice     string    `json:"voice"`
}

// upstreamRequest is the body sent to OpenAI. The session shape mirrors the
// runtime session config; only the fields the mint endpoint needs are set.
type upstreamRequest struct {
	Session upstreamSession `json:"session"`
}
type upstreamSession struct {
	Type  string `json:"type"`
	Model string `json:"model"`
}

// upstreamResponse is the subset of OpenAI's response we consume.
type upstreamResponse struct {
	Value     string `json:"value"`
	ExpiresAt int64  `json:"expires_at"`
}

// Mint requests a fresh ephemeral secret. Returns an error the handler maps to
// a generic message; the upstream error body is never forwarded to the client.
func (m *Minter) Mint(ctx context.Context, requestedModel, requestedVoice string) (Secret, error) {
	if m.APIKey == "" {
		return Secret{}, errors.New("realtime is not configured")
	}
	endpoint := m.URL
	if endpoint == "" {
		endpoint = upstreamURL
	}
	model := m.resolveModel(requestedModel)
	voice := m.resolveVoice(requestedVoice)
	if model == "" || voice == "" {
		return Secret{}, errors.New("requested realtime profile is not allowed")
	}
	body, err := json.Marshal(upstreamRequest{Session: upstreamSession{Type: "realtime", Model: model}})
	if err != nil {
		return Secret{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return Secret{}, err
	}
	req.Header.Set("Authorization", "Bearer "+m.APIKey)
	req.Header.Set("Content-Type", "application/json")

	client := m.HTTP
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return Secret{}, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return Secret{}, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return Secret{}, fmt.Errorf("realtime mint upstream status %d", resp.StatusCode)
	}
	var parsed upstreamResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return Secret{}, err
	}
	if parsed.Value == "" {
		return Secret{}, errors.New("realtime mint returned no secret")
	}
	expires := time.Unix(parsed.ExpiresAt, 0).UTC()
	if parsed.ExpiresAt == 0 {
		expires = time.Now().Add(time.Minute).UTC()
	}
	return Secret{Value: parsed.Value, ExpiresAt: expires, Model: model, Voice: voice}, nil
}

func (m *Minter) resolveModel(requested string) string {
	if requested == "" {
		return m.Model
	}
	if allowed(requested, m.AllowedModels, m.Model) {
		return requested
	}
	return ""
}

func (m *Minter) resolveVoice(requested string) string {
	if requested == "" {
		return m.Voice
	}
	if allowed(requested, m.AllowedVoices, m.Voice) {
		return requested
	}
	return ""
}

func allowed(value string, configured []string, fallback string) bool {
	if len(configured) == 0 {
		return value == fallback
	}
	for _, item := range configured {
		if value == item {
			return true
		}
	}
	return false
}
