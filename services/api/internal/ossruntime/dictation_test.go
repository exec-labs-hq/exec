package ossruntime_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/exec/api/internal/config"
	"github.com/exec/api/internal/dictation"
	apihttp "github.com/exec/api/internal/http"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/inference/providers/openrouter"
	"github.com/exec/api/internal/ossruntime"
)

func TestOSSOpenRouterDictationUsesDefaultPolicyAndSwitchesProviders(t *testing.T) {
	t.Setenv("EXEC_INFERENCE_ALLOWED_MODELS", "")
	cfg := config.Load().Inference
	cfg.GeminiAPIKey = ""
	cfg.Gateway.OpenRouter.APIKey = ""
	allowFinish := make(chan struct{}, 1)
	defer close(allowFinish)
	ownerLedger := &dictationTestLedger{settled: make(chan inference.Outcome, 4), allowFinish: allowFinish}
	openRouter := newOpenRouterDictationUpstream(t)
	gemini := newGeminiDictationUpstream(t)
	rt, err := ossruntime.New(ossruntime.Config{
		Inference:         cfg,
		Logger:            slog.New(slog.NewTextHandler(io.Discard, nil)),
		Tokens:            testVerifier{},
		GeminiUpstreamURL: gemini.URL,
		BuildGateway: func(key string) (*inference.Gateway, error) {
			client, err := openrouter.New(openrouter.Config{APIKey: key, BaseURL: openRouter.server.URL})
			if err != nil {
				return nil, err
			}
			registry, err := inference.NewRegistry(client.Provider())
			if err != nil {
				return nil, err
			}
			return inference.NewGateway(inference.GatewayConfig{
				Registry: registry, Ledger: ownerLedger,
				Policy: inference.Policy{DefaultProvider: cfg.Gateway.DefaultProvider, Allowed: cfg.Gateway.AllowedModels},
			})
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { rt.Shutdown(0) })
	router := apihttp.NewRouter(apihttp.Dependencies{
		Authenticate: authmw.RequireOSSUser(nil, testVerifier{}),
		Dictation:    rt.Dictation(), VoiceLive: rt.VoiceLive(), VoicePreview: rt.VoicePreview(), OSSProviders: rt.Providers(),
	})
	h := &ossTestHarness{rt: rt, router: router}
	server := httptest.NewServer(h.router)
	t.Cleanup(server.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	update := func(body string) {
		t.Helper()
		if rec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", body); rec.Code != http.StatusOK {
			t.Fatalf("providers PUT got status %d: %s", rec.Code, rec.Body.String())
		}
	}
	connect := func() *websocket.Conn {
		t.Helper()
		conn, _, err := websocket.Dial(ctx, server.URL+"/v1/dictation/live?language=pt-BR",
			&websocket.DialOptions{HTTPHeader: http.Header{"Authorization": {"Bearer " + testToken}}})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.CloseNow() })
		return conn
	}

	update(`{"gemini_api_key":"","openrouter_api_key":"router-test"}`)
	assert503Error(t, h.doLoopback(t, http.MethodGet, "/v1/voice/live", ""),
		"voice_not_configured", "Gemini API key is not configured.")
	assert503Error(t, h.doLoopback(t, http.MethodPost, "/v1/voice/preview", `{"voice":"Puck"}`),
		"voice_not_configured", "Gemini API key is not configured.")
	fallback := connect()
	sendDictationTake(t, ctx, fallback, "first")
	expectDictationText(t, ctx, fallback, "first", "plain transcript")
	// The text arrives before the settlement is allowed to complete.
	allowFinish <- struct{}{}
	outcome := expectValue(t, ownerLedger.settled)
	entries := ownerLedger.Entries()
	if len(entries) != 1 || entries[0].Owner.UserID != "user_osslocal" || entries[0].Provider != openrouter.Name ||
		entries[0].Operation != inference.OperationTranscribe || outcome.Cost != inference.CostReported ||
		outcome.Status != inference.OutcomeOK || outcome.Usage.Cost != "0.00025" ||
		outcome.Usage.Quantity(inference.MeterInputAudioMS) != 100 || outcome.Usage.Quantity(inference.MeterInputTokens) != 26 {
		t.Fatalf("dictation was not metered as an authenticated OpenRouter transcription: %+v", entries)
	}

	openRouter.block.Store(true)
	sendDictationTake(t, ctx, fallback, "in-flight")
	expectValue(t, openRouter.started)
	update(`{"gemini_api_key":"google-test","openrouter_api_key":"router-test"}`)
	if _, _, err := fallback.Read(ctx); err == nil || ctx.Err() != nil {
		t.Fatalf("adding Gemini must serve via a new socket, got %v", err)
	}
	expectValue(t, openRouter.canceled)
	allowFinish <- struct{}{}
	if outcome = expectValue(t, ownerLedger.settled); outcome.Status != inference.OutcomeCanceled || outcome.Cost != inference.CostUnknown {
		t.Fatalf("canceled upload must settle with unknown cost: %+v", outcome)
	}

	direct := connect()
	sendDictationTake(t, ctx, direct, "direct")
	expectDictationText(t, ctx, direct, "direct", "live transcript")
	if total := openRouter.calls.Load(); total != 2 {
		t.Fatalf("expected two deliberate OpenRouter requests, got %d", total)
	}
}

type dictationTestLedger struct {
	inferencetest.Ledger
	settled     chan inference.Outcome
	allowFinish chan struct{}
}

func (l *dictationTestLedger) Finish(ctx context.Context, id string, outcome inference.Outcome) error {
	<-l.allowFinish
	if err := l.Ledger.Finish(ctx, id, outcome); err != nil {
		return err
	}
	l.settled <- outcome
	return nil
}

type dictationUpstream struct {
	server            *httptest.Server
	started, canceled chan struct{}
	calls             atomic.Int32
	block             atomic.Bool
}

func newOpenRouterDictationUpstream(t *testing.T) *dictationUpstream {
	t.Helper()
	up := &dictationUpstream{started: make(chan struct{}, 1), canceled: make(chan struct{}, 1)}
	up.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		up.calls.Add(1)
		var body struct {
			Model                  string   `json:"model"`
			Language               string   `json:"language"`
			ResponseFormat         string   `json:"response_format"`
			TimestampGranularities []string `json:"timestamp_granularities"`
			InputAudio             struct {
				Format string `json:"format"`
				Data   string `json:"data"`
			} `json:"input_audio"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode OpenRouter transcription request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if r.URL.Path != "/api/v1/audio/transcriptions" || r.Method != http.MethodPost ||
			r.Header.Get("Authorization") != "Bearer router-test" || body.Model != dictation.OpenRouterModel ||
			body.Language != "pt" || body.ResponseFormat != "json" || len(body.TimestampGranularities) != 0 || body.InputAudio.Format != "wav" {
			t.Error("OpenRouter request did not use plain transcription with the correct model, key and language")
		}
		wav, err := base64.StdEncoding.DecodeString(body.InputAudio.Data)
		if err != nil || len(wav) != 44+4800 || string(wav[:4]) != "RIFF" || string(wav[8:12]) != "WAVE" ||
			binary.LittleEndian.Uint16(wav[22:24]) != 1 || binary.LittleEndian.Uint32(wav[24:28]) != 24_000 ||
			binary.LittleEndian.Uint16(wav[34:36]) != 16 || binary.LittleEndian.Uint32(wav[40:44]) != 4800 {
			t.Error("OpenRouter did not receive a correctly framed WAV")
		}
		if up.block.Load() {
			up.started <- struct{}{}
			<-r.Context().Done()
			up.canceled <- struct{}{}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"text":"plain transcript","usage":{"cost":0.00025,"input_tokens":26,"output_tokens":2}}`)
	}))
	t.Cleanup(up.server.Close)
	return up
}

func newGeminiDictationUpstream(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		conn, err := websocket.Accept(w, req, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		for {
			_, payload, err := conn.Read(req.Context())
			if err != nil {
				return
			}
			if bytes.Contains(payload, []byte(`"setup"`)) {
				_ = conn.Write(req.Context(), websocket.MessageText, []byte(`{"setupComplete":{}}`))
			} else if bytes.Contains(payload, []byte(`"activityEnd"`)) {
				_ = conn.Write(req.Context(), websocket.MessageText, []byte(`{"serverContent":{"inputTranscription":{"text":"live transcript"},"generationComplete":true}}`))
			}
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func sendDictationTake(t *testing.T, ctx context.Context, conn *websocket.Conn, take string) {
	t.Helper()
	for _, frame := range []map[string]string{
		{"type": "take.start", "take": take},
		{"type": "take.audio", "data": base64.StdEncoding.EncodeToString(make([]byte, 4800))},
		{"type": "take.end"},
	} {
		if err := wsjson.Write(ctx, conn, frame); err != nil {
			t.Fatal(err)
		}
	}
}

func expectDictationText(t *testing.T, ctx context.Context, conn *websocket.Conn, take, text string) {
	t.Helper()
	var frame map[string]string
	if err := wsjson.Read(ctx, conn, &frame); err != nil || frame["type"] != "take.final" || frame["take"] != take || frame["text"] != text {
		t.Fatalf("dictation frame = %v, error %v, expected %s to deliver %q", frame, err, take, text)
	}
}

func expectValue[T any](t *testing.T, ch <-chan T) T {
	t.Helper()
	select {
	case value := <-ch:
		return value
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for dictation work")
	}
	var zero T
	return zero
}
