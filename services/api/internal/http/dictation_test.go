package http

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/dictation"
	"github.com/exec/api/internal/http/handlers"
)

func dictationRouter(t *testing.T, maxPerUser int) *httptest.Server {
	t.Helper()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		for {
			if _, _, err := conn.Read(r.Context()); err != nil {
				return
			}
		}
	}))
	t.Cleanup(upstream.Close)
	relay, err := dictation.New(dictation.Config{
		APIKey: "sk-server", UpstreamURL: upstream.URL, MaxPerUser: maxPerUser,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewRouter(Dependencies{
		Authenticate: testAuthentication,
		Dictation:    &handlers.Dictation{Relay: relay},
	}))
	t.Cleanup(server.Close)
	return server
}

func TestDictationRequiresSignInAndAValidLanguage(t *testing.T) {
	server := dictationRouter(t, 2)
	anonymous, err := http.Get(server.URL + "/v1/dictation/live")
	if err != nil {
		t.Fatal(err)
	}
	defer anonymous.Body.Close()
	if anonymous.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401: an anonymous caller must never reach the server key", anonymous.StatusCode)
	}
	request, _ := http.NewRequest(http.MethodGet, server.URL+"/v1/dictation/live?language=not-a-language-tag", nil)
	request.Header.Set("Authorization", "Bearer test-clerk-token")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400: the language is sent to Google, so it is checked first", response.StatusCode)
	}
}

func TestDictationLimitsSocketsPerPerson(t *testing.T) {
	server := dictationRouter(t, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	options := &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer test-clerk-token"}}}
	first, _, err := websocket.Dial(ctx, server.URL+"/v1/dictation/live?language=hi", options)
	if err != nil {
		t.Fatalf("a signed-in caller must be able to connect: %v", err)
	}
	defer first.CloseNow()
	_, response, err := websocket.Dial(ctx, server.URL+"/v1/dictation/live", options)
	if err == nil {
		t.Fatal("a second simultaneous socket should be refused")
	}
	if response == nil || response.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("response = %v, want 429", response)
	}
}
