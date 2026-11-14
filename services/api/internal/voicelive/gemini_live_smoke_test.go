package voicelive

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// This opt-in test buys one bounded Gemini session. The caller supplies the approved production
// session.start and synthetic PCM24k saying "Open voice settings". Fixtures and credentials are
// never printed, and the only tool result is simulated: no desktop action is executed.
func TestGeminiLiveSmokeSpeechToolAndSpokenResult(t *testing.T) {
	if os.Getenv("EXEC_GEMINI_LIVE_SMOKE") != "1" {
		t.Skip("set EXEC_GEMINI_LIVE_SMOKE=1 to run the paid provider smoke test")
	}
	key := os.Getenv("GOOGLE_GEMINI_API_KEY")
	if key == "" {
		t.Fatal("phase=configuration missing_key=true")
	}
	start := geminiSmokeFixture(t, "EXEC_GEMINI_SMOKE_START", maxClientFrame)
	pcm := geminiSmokeFixture(t, "EXEC_GEMINI_SMOKE_PCM", 10*sampleRate*2)
	var first struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(start, &first) != nil || first.Type != "session.start" || len(pcm)%2 != 0 {
		t.Fatal("phase=configuration invalid_fixture=true")
	}
	relay, err := New(Config{
		Provider: ProviderGemini, APIKey: key, MaxSession: 35 * time.Second,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	if err != nil {
		t.Fatal("phase=construct failed=true")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		relay.Serve(w, r, "gemini_smoke_user")
	}))
	defer server.Close()
	client, _, err := websocket.Dial(ctx, server.URL, nil)
	if err != nil {
		t.Fatal("phase=connect failed=true")
	}
	defer client.CloseNow()
	client.SetReadLimit(maxUpstreamSize)
	if client.Write(ctx, websocket.MessageText, start) != nil {
		t.Fatal("phase=start write_failed=true")
	}
	for geminiSmokeRead(t, ctx, client, "start").Type != "session.started" {
	}

	uploadDone, uploadError := make(chan struct{}), make(chan error, 1)
	go func() {
		defer close(uploadDone)
		if err := geminiSmokePCM(ctx, client, pcm); err != nil {
			uploadError <- err
			cancel()
		}
	}()
	defer func() {
		cancel()
		_ = client.CloseNow()
		<-uploadDone
	}()

	answered, heardUser := false, false
	spokenBytes := 0
	requireTranscript := os.Getenv("EXEC_GEMINI_SMOKE_REQUIRE_TRANSCRIPT") == "1"
	for spokenBytes < 4800 || !answered || (requireTranscript && !heardUser) {
		frame := geminiSmokeRead(t, ctx, client, "speech_tool_result")
		switch frame.Type {
		case "session.input_transcript.delta":
			heardUser = heardUser || strings.TrimSpace(frame.Delta) != ""
		case "response.event":
			item := frame.Event.Item
			if frame.Event.Type != "response.output_item.done" || item.Type != "function_call" {
				continue
			}
			// The relay's job is to surface exactly one declared, correlated call. Which tool the model
			// picks for the sentence is the model's judgement: it is reported with safe facts, and only
			// enforced when EXEC_GEMINI_SMOKE_STRICT_TOOL=1, so model variability is not mistaken for a
			// relay fault and nobody is tempted to rerun until green.
			tool := geminiSmokeDescribe(item.Name, item.Arguments, answered)
			if answered || item.CallID == "" || !tool.declared {
				t.Fatalf("phase=tool relay_fault=true %s", tool)
			}
			t.Logf("phase=tool %s", tool)
			if !tool.expected && os.Getenv("EXEC_GEMINI_SMOKE_STRICT_TOOL") == "1" {
				t.Fatalf("phase=tool expected_open_voice_settings=false %s", tool)
			}
			simulated := `{"ok":true}`
			if tool.expected {
				simulated = `{"ok":true,"opened":"voice_settings"}`
			}
			geminiSmokeSend(t, ctx, client, map[string]any{
				"type": "response.item.create", "event_id": "gemini_smoke_result",
				"item": map[string]any{"type": "function_call_output", "call_id": item.CallID,
					"output": simulated},
			})
			geminiSmokeSend(t, ctx, client, map[string]any{"type": "response.create", "event_id": "gemini_smoke_continue"})
			answered = true
		case "session.output_audio.delta":
			if audio, err := base64.StdEncoding.DecodeString(frame.Delta); answered && err == nil &&
				len(audio)%2 == 0 && len(bytes.Trim(audio, "\x00")) > 0 {
				spokenBytes += len(audio)
			}
		case "session.closed":
			t.Fatal("phase=speech_tool_result closed_early=true")
		}
	}
	select {
	case <-uploadDone:
	case <-ctx.Done():
		t.Fatal("phase=audio_upload timed_out=true")
	}
	select {
	case <-uploadError:
		t.Fatal("phase=audio_upload failed=true")
	default:
	}
	geminiSmokeSend(t, ctx, client, map[string]any{"type": "session.close"})
	for geminiSmokeRead(t, ctx, client, "close").Type != "session.closed" {
	}
	t.Logf("started=true tool_answered=%t spoken_audio=true user_transcript=%t closed=true", answered, heardUser)
	if !requireTranscript && !heardUser {
		t.Log("phase=transcript heard=false (set EXEC_GEMINI_SMOKE_REQUIRE_TRANSCRIPT=1 to require it)")
	}
}

type geminiSmokeFrame struct {
	Type  string `json:"type"`
	Delta string `json:"delta"`
	Event struct {
		Type string `json:"type"`
		Item struct {
			Type      string `json:"type"`
			Name      string `json:"name"`
			CallID    string `json:"call_id"`
			Arguments string `json:"arguments"`
		} `json:"item"`
	} `json:"event"`
}

func geminiSmokeRead(t *testing.T, ctx context.Context, client *websocket.Conn, phase string) geminiSmokeFrame {
	t.Helper()
	_, raw, err := client.Read(ctx)
	if err != nil {
		t.Fatalf("phase=%s read_failed=true", phase)
	}
	var frame geminiSmokeFrame
	if json.Unmarshal(raw, &frame) != nil || frame.Type == "error" {
		t.Fatalf("phase=%s relay_error=true", phase)
	}
	return frame
}

func geminiSmokeSend(t *testing.T, ctx context.Context, client *websocket.Conn, frame any) {
	t.Helper()
	raw, err := json.Marshal(frame)
	if err != nil || client.Write(ctx, websocket.MessageText, raw) != nil {
		t.Fatal("phase=control write_failed=true")
	}
}

func geminiSmokeFixture(t *testing.T, variable string, limit int) []byte {
	t.Helper()
	file, err := os.Open(os.Getenv(variable))
	if err != nil {
		t.Fatalf("phase=fixture variable=%s unreadable=true", variable)
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil || len(data) == 0 || len(data) > limit {
		t.Fatalf("phase=fixture variable=%s invalid_size=true", variable)
	}
	return data
}

func geminiSmokePCM(ctx context.Context, client *websocket.Conn, pcm []byte) error {
	const chunkBytes = 4800
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	// Two seconds of paced silence lets automatic voice activity detection finish the request.
	for offset := 0; offset < len(pcm)+20*chunkBytes; offset += chunkBytes {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		}
		chunk := make([]byte, chunkBytes)
		if offset < len(pcm) {
			copy(chunk, pcm[offset:min(offset+chunkBytes, len(pcm))])
		}
		raw, _ := json.Marshal(map[string]string{
			"type": "session.input_audio.append", "audio": base64.StdEncoding.EncodeToString(chunk),
		})
		if client.Write(ctx, websocket.MessageText, raw) != nil {
			return errors.New("audio write failed")
		}
	}
	return nil
}

// smokeTools are the functions the desktop declares; anything else from the provider is a relay fault.
var smokeTools = map[string]bool{
	"start_task": true, "switch_project": true, "choose_agent": true, "list_options": true,
	"create_loop": true, "open": true, "stop_task": true, "task_status": true, "explain": true,
}

var smokeScreens = map[string]bool{
	"home": true, "loops": true, "plans": true, "memory": true, "library": true, "settings": true,
	"agent_settings": true, "voice_settings": true, "permissions": true, "notification_settings": true,
	"usage": true, "latest_task": true,
}

// smokeTool is what is safe to print about a tool call: names and enumerated values only, never
// free text the model or the person produced.
type smokeTool struct {
	name, screen         string
	declared, expected   bool
	argsValid, duplicate bool
}

func (c smokeTool) String() string {
	return "name=" + c.name + " screen=" + c.screen + " declared=" + boolWord(c.declared) +
		" args_valid=" + boolWord(c.argsValid) + " duplicate_call=" + boolWord(c.duplicate) +
		" matched_expected=" + boolWord(c.expected)
}

func boolWord(v bool) string {
	if v {
		return "true"
	}
	return "false"
}

func geminiSmokeDescribe(name, arguments string, duplicate bool) smokeTool {
	tool := smokeTool{name: "other", screen: "none", duplicate: duplicate, declared: smokeTools[name]}
	if tool.declared {
		tool.name = name
	}
	var args struct {
		Screen string `json:"screen"`
	}
	tool.argsValid = json.Unmarshal([]byte(arguments), &args) == nil
	if args.Screen != "" {
		tool.screen = "other"
		if smokeScreens[args.Screen] {
			tool.screen = args.Screen
		}
	}
	tool.expected = tool.name == "open" && tool.screen == "voice_settings" && tool.argsValid
	return tool
}

// The diagnostic line may be pasted anywhere, so it carries enumerated values only.
func TestSmokeDiagnosticsNeverEchoFreeText(t *testing.T) {
	got := geminiSmokeDescribe("rm -rf secret-tool", `{"screen":"my private words"}`, false).String()
	for _, leak := range []string{"rm -rf", "secret", "private", "words"} {
		if strings.Contains(got, leak) {
			t.Fatalf("diagnostic leaked %q: %s", leak, got)
		}
	}
	if want := "name=other screen=other declared=false args_valid=true duplicate_call=false matched_expected=false"; got != want {
		t.Fatalf("got %q", got)
	}
	if ok := geminiSmokeDescribe("open", `{"screen":"voice_settings"}`, false); !ok.expected || !ok.declared {
		t.Fatalf("the expected call was not recognised: %s", ok)
	}
}
