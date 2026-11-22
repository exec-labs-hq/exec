package http

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/voicelive"
)

// liveRouter serves the real router with a relay pointed at an upstream that accepts and holds.
func liveRouter(t *testing.T, maxPerUser int) *httptest.Server {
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
	relay, err := voicelive.New(voicelive.Config{
		APIKey: "sk-server", UpstreamURL: upstream.URL, MaxPerUser: maxPerUser,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewRouter(Dependencies{
		Authenticate: testAuthentication,
		VoiceLive:    &handlers.VoiceLive{Relay: relay},
	}))
	t.Cleanup(server.Close)
	return server
}

func TestVoiceLiveRequiresSignIn(t *testing.T) {
	server := liveRouter(t, 2)
	response, err := http.Get(server.URL + "/v1/voice/live")
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401: an anonymous caller must never reach the server key", response.StatusCode)
	}
}

func TestVoiceLiveUpgradesForASignedInCallerAndLimitsSessionsPerPerson(t *testing.T) {
	server := liveRouter(t, 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	options := &websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer test-clerk-token"}}}

	first, _, err := websocket.Dial(ctx, server.URL+"/v1/voice/live", options)
	if err != nil {
		t.Fatalf("a signed-in caller must be able to connect: %v", err)
	}
	defer first.CloseNow()
	start := `{"type":"session.start","session":{"model":"gemini-3.8-live"}}`
	if err := first.Write(ctx, websocket.MessageText, []byte(start)); err != nil {
		t.Fatal(err)
	}

	// The slot is held for the life of the first session, so a second one is refused with a status.
	_, response, err := websocket.Dial(ctx, server.URL+"/v1/voice/live", options)
	if err == nil {
		t.Fatal("a second simultaneous session should be refused")
	}
	if response == nil || response.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("second session status = %v, want 429", response)
	}
	body, _ := io.ReadAll(response.Body)
	if !strings.Contains(string(body), "voice_busy") {
		t.Fatalf("body = %s", body)
	}

	// Ending the first frees the slot.
	first.Close(websocket.StatusNormalClosure, "")
	deadline := time.Now().Add(3 * time.Second)
	for {
		again, _, err := websocket.Dial(ctx, server.URL+"/v1/voice/live", options)
		if err == nil {
			again.CloseNow()
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("the slot was never released: %v", err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
