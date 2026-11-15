package voicepreview

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/coder/websocket"
)

const (
	geminiURL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
	// Gemini Live speaks 16-bit mono PCM at 24 kHz.
	pcmRate = 24000
	// 24,000 samples/s * 2 bytes/sample * 20 s = 960,000 bytes (48,000 bytes per second).
	maxPCMBytes     = pcmRate * 2 * 20
	maxFrameBytes   = 1 << 20
	maxGeminiActive = 2
	geminiPrompt    = "Please say exactly this sentence aloud, in a friendly, upbeat, warm Baymax voice, and say nothing else: " + sample
)

// geminiTimeout bounds one whole preview request, including any wait for a slot. It is a var only
// so tests can shorten it.
var geminiTimeout = 20 * time.Second

// defaultLiveModel is used when no Live model is configured, matching the real call.
const defaultLiveModel = "gemini-3.8-live"

// previewMIME is the only inline audio format accepted: raw 16-bit PCM at 24 kHz.
const previewMIME = "audio/pcm;rate=24000"

var errGemini = errors.New("gemini preview failed")

type liveMessage struct {
	Error         json.RawMessage `json:"error"`
	SetupComplete *struct{}       `json:"setupComplete"`
	ServerContent *struct {
		TurnComplete bool `json:"turnComplete"`
		ModelTurn    *struct {
			Parts []struct {
				InlineData *struct {
					MimeType string `json:"mimeType"`
					Data     string `json:"data"`
				} `json:"inlineData"`
			} `json:"parts"`
		} `json:"modelTurn"`
	} `json:"serverContent"`
}

// geminiClip plays the fixed sample through the same Live model and voice a real call uses and
// returns it as WAV. Provider failures are flattened to errGemini so no provider text escapes. A
// caller cancellation keeps its identity (context.Canceled) inside the package, so a waiter sharing
// this synthesis can tell "the leader left" from "the provider failed" and start its own.
func (h *Handler) geminiClip(ctx context.Context, voice string) (clip, error) {
	h.slotsOnce.Do(func() { h.slots = make(chan struct{}, maxGeminiActive) })
	select {
	case h.slots <- struct{}{}:
		defer func() { <-h.slots }()
	case <-ctx.Done():
		return clip{}, cancelled(ctx)
	}
	pcm, err := h.livePCM(ctx, voice)
	if err != nil || len(pcm) == 0 {
		return clip{}, cancelled(ctx)
	}
	return clip{mime: "audio/wav", data: wav(pcm)}, nil
}

// cancelled reports why a synthesis stopped: the caller's cancellation, otherwise a generic failure.
// An expired deadline stays a generic failure: that is the provider being slow, not a caller leaving.
func cancelled(ctx context.Context) error {
	if errors.Is(ctx.Err(), context.Canceled) {
		return context.Canceled
	}
	return errGemini
}

func (h *Handler) livePCM(ctx context.Context, voice string) ([]byte, error) {
	url := h.UpstreamURL
	if url == "" {
		url = geminiURL
	}
	// Dial owns the HTTP response body; the websocket library closes it on every path.
	//nolint:bodyclose
	conn, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{
		HTTPClient: h.HTTP,
		HTTPHeader: http.Header{"X-Goog-Api-Key": []string{h.APIKey}},
	})
	if err != nil {
		return nil, errGemini
	}
	defer func() { _ = conn.CloseNow() }()
	conn.SetReadLimit(maxFrameBytes)

	model := strings.TrimPrefix(strings.TrimSpace(h.Model), "models/")
	if model == "" {
		model = defaultLiveModel
	}
	if err := writeJSON(ctx, conn, map[string]any{"setup": map[string]any{
		"model": "models/" + model,
		"generationConfig": map[string]any{
			"responseModalities": []string{"AUDIO"},
			"speechConfig": map[string]any{"voiceConfig": map[string]any{
				"prebuiltVoiceConfig": map[string]any{"voiceName": voice}}},
		},
	}}); err != nil {
		return nil, errGemini
	}
	if _, err := readUntil(ctx, conn, nil, true); err != nil {
		return nil, errGemini
	}
	if err := writeJSON(ctx, conn, map[string]any{"clientContent": map[string]any{
		"turns":        []any{map[string]any{"role": "user", "parts": []any{map[string]any{"text": geminiPrompt}}}},
		"turnComplete": true,
	}}); err != nil {
		return nil, errGemini
	}
	var pcm []byte
	if pcm, err = readUntil(ctx, conn, pcm, false); err != nil {
		return nil, errGemini
	}
	return pcm, nil
}

func writeJSON(ctx context.Context, conn *websocket.Conn, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return conn.Write(ctx, websocket.MessageText, b)
}

// readUntil reads frames until setupComplete (setup) or serverContent.turnComplete, appending PCM.
// Output past maxPCMBytes is an error, never a silently truncated sample.
func readUntil(ctx context.Context, conn *websocket.Conn, pcm []byte, setup bool) ([]byte, error) {
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return nil, err
		}
		var m liveMessage
		if json.Unmarshal(data, &m) != nil {
			return nil, errGemini
		}
		if len(m.Error) > 0 && string(m.Error) != "null" {
			return nil, errGemini
		}
		if setup {
			if m.SetupComplete != nil {
				return nil, nil
			}
			continue
		}
		if m.ServerContent == nil {
			continue
		}
		if m.ServerContent.ModelTurn != nil {
			for _, p := range m.ServerContent.ModelTurn.Parts {
				if p.InlineData == nil {
					continue
				}
				if strings.ToLower(strings.ReplaceAll(p.InlineData.MimeType, " ", "")) != previewMIME {
					return nil, errGemini
				}
				chunk, err := base64.StdEncoding.DecodeString(p.InlineData.Data)
				if err != nil || len(pcm)+len(chunk) > maxPCMBytes {
					return nil, errGemini
				}
				pcm = append(pcm, chunk...)
			}
		}
		if m.ServerContent.TurnComplete {
			if len(pcm)%2 != 0 {
				return nil, errGemini
			}
			return pcm, nil
		}
	}
}

func wav(pcm []byte) []byte {
	h := make([]byte, 44, 44+len(pcm))
	copy(h[0:], "RIFF")
	binary.LittleEndian.PutUint32(h[4:], uint32(36+len(pcm)))
	copy(h[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(h[16:], 16)
	binary.LittleEndian.PutUint16(h[20:], 1)
	binary.LittleEndian.PutUint16(h[22:], 1)
	binary.LittleEndian.PutUint32(h[24:], pcmRate)
	binary.LittleEndian.PutUint32(h[28:], pcmRate*2)
	binary.LittleEndian.PutUint16(h[32:], 2)
	binary.LittleEndian.PutUint16(h[34:], 16)
	copy(h[36:], "data")
	binary.LittleEndian.PutUint32(h[40:], uint32(len(pcm)))
	return append(h, pcm...)
}
