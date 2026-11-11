package voicelive

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// Run against the real service, through the relay. Skipped unless EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY
// are set, because it spends a few seconds of voice billing:
//
//	set -a; . ../../../../.env; set +a; EXEC_LIVE_SMOKE=1 go test ./internal/voicelive -run Smoke -v
func TestSmokeASpokenRequestThroughTheRelayIsDelegatedAndTheResultIsSpoken(t *testing.T) {
	key := os.Getenv("OPENAI_API_KEY")
	if os.Getenv("EXEC_LIVE_SMOKE") != "1" || key == "" {
		t.Skip("set EXEC_LIVE_SMOKE=1 and OPENAI_API_KEY to run against the real service")
	}
	pcm := synthesize(t, key, "Hey, can you check how many files are in my project folder?")

	relay, err := New(Config{APIKey: key})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		relay.Serve(w, r, "smoke_user")
	}))
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	client, _, err := websocket.Dial(ctx, server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer client.CloseNow()
	client.SetReadLimit(4 << 20)

	frames := make(chan map[string]any, 256)
	go func() {
		defer close(frames)
		for {
			_, data, err := client.Read(ctx)
			if err != nil {
				return
			}
			var frame map[string]any
			if json.Unmarshal(data, &frame) == nil {
				frames <- frame
			}
		}
	}()
	send := func(frame map[string]any) {
		data, _ := json.Marshal(frame)
		if err := client.Write(ctx, websocket.MessageText, data); err != nil {
			t.Fatal(err)
		}
	}
	waitFor := func(match func(map[string]any) bool, what string) map[string]any {
		t.Helper()
		timeout := time.After(30 * time.Second)
		for {
			select {
			case frame, ok := <-frames:
				if !ok {
					t.Fatalf("connection closed waiting for %s", what)
				}
				if match(frame) {
					return frame
				}
			case <-timeout:
				t.Fatalf("timed out waiting for %s", what)
			}
		}
	}
	ofType := func(kind string) func(map[string]any) bool {
		return func(f map[string]any) bool { return f["type"] == kind }
	}

	send(map[string]any{"type": "session.start", "session": map[string]any{
		"model": "gpt-live-1", "instructions": "Be brief. Delegate anything about files to the backend.",
		"audio": map[string]any{"output": map[string]any{"voice": "marin"}},
	}})
	waitFor(ofType("session.started"), "session.started")

	const chunk = 4800 // 100 ms of 24 kHz 16-bit audio
	for i := 0; i < len(pcm); i += chunk {
		send(map[string]any{"type": "session.input_audio.append", "audio": encode(pcm[i:min(i+chunk, len(pcm))])})
		time.Sleep(100 * time.Millisecond)
	}
	silence := encode(make([]byte, chunk))
	for i := 0; i < 15; i++ {
		send(map[string]any{"type": "session.input_audio.append", "audio": silence})
	}

	delegation := waitFor(ofType("session.delegation.created"), "a delegation")["delegation"].(map[string]any)
	send(map[string]any{
		"type": "session.commentary.append", "event_id": "r1", "delegation_id": delegation["id"],
		"content": "I looked in the project folder. It has twelve files.",
	})
	var spoken strings.Builder
	waitFor(func(f map[string]any) bool {
		if f["type"] == "session.output_transcript.delta" {
			spoken.WriteString(f["delta"].(string))
		}
		text := strings.ToLower(spoken.String())
		return strings.Contains(text, "twelve") || strings.Contains(text, "12")
	}, "the result to be spoken")

	send(map[string]any{"type": "session.close"})
	closed := waitFor(ofType("session.closed"), "session.closed")
	if seconds, _ := closed["usage"].(map[string]any)["seconds"].(float64); seconds <= 0 {
		t.Fatalf("no voice time reported: %v", closed)
	}
}

func synthesize(t *testing.T, key, text string) []byte {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"model": "gpt-4o-mini-tts", "voice": "marin", "input": text, "response_format": "pcm"})
	req, _ := http.NewRequest(http.MethodPost, "https://api.openai.com/v1/audio/speech", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+key)
	req.Header.Set("Content-Type", "application/json")
	response, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	data, _ := io.ReadAll(response.Body)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("speech synthesis failed with %d", response.StatusCode)
	}
	return data
}

func encode(pcm []byte) string {
	out := new(bytes.Buffer)
	enc := json.NewEncoder(out)
	_ = enc.Encode(pcm) // base64 string
	return strings.Trim(strings.TrimSpace(out.String()), `"`)
}
