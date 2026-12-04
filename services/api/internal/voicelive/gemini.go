package voicelive

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/coder/websocket"
)

// ProviderGemini is the voice live provider served by the relay.
const (
	ProviderGemini = "gemini"

	// GeminiModel is the only Gemini Live model the relay serves.
	GeminiModel = "gemini-4-live"
	// LegacyGeminiModel is the previous pin. Desktop builds and .env files written before the upgrade
	// still name it, so it is accepted as an alias for GeminiModel instead of failing every call.
	LegacyGeminiModel = "gemini-3.8-live"
	// GeminiUpstreamURL is the official Gemini Live websocket endpoint. The key goes in a header, never the URL.
	GeminiUpstreamURL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
	// DefaultGeminiVoice is used when the caller names no voice.
	DefaultGeminiVoice = "Puck"

	geminiInputMime = "audio/pcm;rate=24000"
	geminiKeyHeader = "x-goog-api-key"
)

type geminiAdapter struct{}

func (geminiAdapter) ServeSession(ctx context.Context, r *Relay, client *websocket.Conn, userID string, started time.Time) {
	r.serveGemini(ctx, client, userID, started)
}

// GeminiVoices are the voices the relay serves for Gemini.
var GeminiVoices = []string{"Puck", "Achird", "Zephyr", "Aoede", "Kore", "Fenrir", "Leda", "Charon", "Sulafat", "Vindemiatrix"}

// canonicalModel trims a model name, drops the "models/" resource prefix and maps the previous
// pin onto the current one. Anything else is returned unchanged so a wrong value is still refused.
func canonicalModel(model string) string {
	model = strings.TrimPrefix(strings.TrimSpace(model), "models/")
	if model == LegacyGeminiModel {
		return GeminiModel
	}
	return model
}

// GeminiConfig validates operator configuration for the Gemini relay and returns the effective
// model and voice allowlist. The desktop pins GeminiModel, so any other model would be refused on
// every call; a stale GPT-Live value is reported here instead. An empty allowlist means every
// supported voice, and a restricted one must name only supported voices and include the default,
// because a person who never picked a voice gets it. Nothing falls back to another provider.
func GeminiConfig(model string, voices []string) (string, []string, error) {
	model = canonicalModel(model)
	if model == "" {
		model = GeminiModel
	}
	if model != GeminiModel {
		return "", nil, fmt.Errorf("EXEC_LIVE_MODEL=%q is not supported: Voice is pinned to %s on the Google key; unset EXEC_LIVE_MODEL (a legacy GPT-Live value cannot be used here)", model, GeminiModel)
	}
	if len(voices) == 0 {
		return model, slices.Clone(GeminiVoices), nil
	}
	allowed := make([]string, 0, len(voices))
	for _, voice := range voices {
		if !slices.Contains(GeminiVoices, voice) {
			return "", nil, fmt.Errorf("EXEC_LIVE_ALLOWED_VOICES names unsupported voice %q; supported voices: %s", voice, strings.Join(GeminiVoices, ", "))
		}
		if !slices.Contains(allowed, voice) {
			allowed = append(allowed, voice)
		}
	}
	if !slices.Contains(allowed, DefaultGeminiVoice) {
		return "", nil, fmt.Errorf("EXEC_LIVE_ALLOWED_VOICES must include the default voice %s, or unset it to allow every supported voice", DefaultGeminiVoice)
	}
	return model, allowed, nil
}

// geminiStart is the checked, rebuilt setup for one session, plus the tool names it may call.
type geminiStart struct {
	setup     map[string]any
	toolNames map[string]bool
}

// frame returns the setup message, asking to resume the server-side session when handle is set.
func (g geminiStart) frame(handle string) ([]byte, error) {
	setup := make(map[string]any, len(g.setup))
	for k, v := range g.setup {
		setup[k] = v
	}
	if handle != "" {
		setup["sessionResumption"] = map[string]any{"handle": handle}
	}
	return json.Marshal(map[string]any{"setup": setup})
}

// sanitizeGeminiStart rebuilds the caller's session.start from an allowlist and size caps.
// Delegate-only instructions are ignored: Gemini calls the tools itself.
func sanitizeGeminiStart(raw []byte, cfg Config) (geminiStart, error) {
	var request startRequest
	if err := json.Unmarshal(raw, &request); err != nil || request.Type != "session.start" {
		return geminiStart{}, errStart
	}
	session := request.Session
	if requested := canonicalModel(session.Model); requested != "" && requested != cfg.Model {
		return geminiStart{}, errors.New("that voice model is not available")
	}
	voice := session.Audio.Output.Voice
	if voice == "" {
		voice = DefaultGeminiVoice
	}
	if !slices.Contains(cfg.AllowedVoices, voice) {
		return geminiStart{}, errors.New("that voice is not available")
	}
	if len(session.Instructions) > maxInstructionBytes {
		return geminiStart{}, errors.New("the instructions are too long")
	}
	tools := session.Delegation.Responses.Tools
	if len(tools) == 0 {
		tools = session.Tools
	}
	if len(tools) > maxTools {
		return geminiStart{}, errors.New("too many tools")
	}
	rebuilt, err := rebuildTools(tools)
	if err != nil {
		return geminiStart{}, err
	}
	names := map[string]bool{}
	declarations := make([]map[string]any, 0, len(rebuilt))
	for _, tool := range rebuilt {
		names[tool["name"].(string)] = true
		declarations = append(declarations, map[string]any{
			"name": tool["name"], "description": tool["description"],
			"parametersJsonSchema": tool["parameters"], "behavior": "NON_BLOCKING",
		})
	}
	setup := map[string]any{
		"model": "models/" + cfg.Model,
		"generationConfig": map[string]any{
			"responseModalities": []string{"AUDIO"},
			"speechConfig": map[string]any{
				"languageCode": "en-US",
				"voiceConfig":  map[string]any{"prebuiltVoiceConfig": map[string]any{"voiceName": voice}},
			},
		},
		"contextWindowCompression": map[string]any{"slidingWindow": map[string]any{}},
		// Measured: wordTimestamp is refused (close 1007), and output transcripts carry no offsets.
		"inputAudioTranscription":  map[string]any{},
		"outputAudioTranscription": map[string]any{},
		"realtimeInputConfig": map[string]any{
			"interimTranscriptTimestampEnabled": true,
			"automaticActivityDetection": map[string]any{
				"startOfSpeechSensitivity": "START_SENSITIVITY_LOW",
				"endOfSpeechSensitivity":   "END_SENSITIVITY_LOW",
				"prefixPaddingMs":          120,
				"silenceDurationMs":        500,
			},
		},
		"sessionResumption": map[string]any{},
	}
	if text := strings.TrimSpace(session.Instructions); text != "" {
		setup["systemInstruction"] = map[string]any{"parts": []map[string]any{{"text": text}}}
	}
	if len(declarations) > 0 {
		setup["tools"] = []map[string]any{{"functionDeclarations": declarations}}
	}
	return geminiStart{setup: setup, toolNames: names}, nil
}

// dialGemini connects with the server key in a header and sends the setup message.
func dialGemini(ctx context.Context, cfg Config, setup []byte) (*websocket.Conn, error) {
	// The handshake response body is owned and closed by the websocket library.
	//nolint:bodyclose
	conn, _, err := websocket.Dial(ctx, cfg.UpstreamURL, &websocket.DialOptions{
		HTTPHeader: http.Header{geminiKeyHeader: {cfg.APIKey}},
	})
	if err != nil {
		return nil, err
	}
	conn.SetReadLimit(maxUpstreamSize)
	if err := conn.Write(ctx, websocket.MessageText, setup); err != nil {
		_ = conn.CloseNow()
		return nil, err
	}
	return conn, nil
}
