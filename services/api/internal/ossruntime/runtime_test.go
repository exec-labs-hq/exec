package ossruntime_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	apihttp "github.com/exec/api/internal/http"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
	"github.com/exec/api/internal/ossruntime"
)

const testToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

type testVerifier struct{}

func (testVerifier) Verify(presented string) bool { return presented == testToken }

type synthStub struct{}

func (synthStub) Synthesize(_ context.Context, _ string) (string, []byte, error) {
	return "audio/wav", []byte("RIFFstubwav"), nil
}

type ossTestHarness struct {
	rt       *ossruntime.Runtime
	router   http.Handler
	mu       sync.Mutex
	gateways map[string]*inference.Gateway
}

func newOSSTestHarness(t *testing.T, upstreamURL string) *ossTestHarness {
	t.Helper()
	quiet := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := &ossTestHarness{gateways: map[string]*inference.Gateway{}}
	rt, err := ossruntime.New(ossruntime.Config{
		Logger:             quiet,
		Tokens:             testVerifier{},
		DrainGrace:         15 * time.Millisecond,
		GeminiUpstreamURL:  upstreamURL,
		PreviewSynthesizer: synthStub{},
		BuildGateway: func(key string) (*inference.Gateway, error) {
			fake := &inferencetest.Provider{
				ModelsFunc: func(context.Context) ([]inference.Model, error) {
					return []inference.Model{{Ref: "anthropic/" + key, Name: key}}, nil
				},
				ChatFunc: func(context.Context, inference.ChatRequest) (inference.ChatResponse, error) {
					return inference.ChatResponse{ID: "resp_" + key, Model: "anthropic/" + key}, nil
				},
			}
			img := &inferencetest.Images{
				Catalog: func(context.Context) ([]inference.ImageModel, error) {
					return []inference.ImageModel{inferencetest.ImageModel()}, nil
				},
			}
			reg, err := inference.NewRegistry(inference.Provider{
				Name: "openrouter", Chat: fake, Decide: fake, Catalog: fake,
				Images: img, ImageCatalog: img,
			})
			if err != nil {
				return nil, err
			}
			gw, err := inference.NewGateway(inference.GatewayConfig{
				Registry:    reg,
				Ledger:      &inferencetest.Ledger{},
				Idempotency: &inferencetest.IdempotencyStore{},
				Logger:      quiet,
				Policy: inference.Policy{
					DefaultProvider: "openrouter",
					Aliases:         map[string]string{"fast": "openrouter:anthropic/" + key},
					Allowed:         []string{"openrouter:anthropic/*", "openrouter:google/*"},
				},
			})
			if err != nil {
				return nil, err
			}
			h.mu.Lock()
			h.gateways[key] = gw
			h.mu.Unlock()
			return gw, nil
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { rt.Shutdown(0) })
	h.rt = rt
	h.router = apihttp.NewRouter(apihttp.Dependencies{
		Authenticate:          authmw.RequireOSSUser(nil, testVerifier{}),
		AuthenticateInference: authmw.RequireOSSUser(nil, testVerifier{}),
		Inference:             rt.Inference(),
		Media:                 rt.Media(),
		VoiceLive:             rt.VoiceLive(),
		Dictation:             rt.Dictation(),
		VoicePreview:          rt.VoicePreview(),
		OSSProviders:          rt.Providers(),
	})
	return h
}

func (h *ossTestHarness) doLoopback(t *testing.T, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	var reader io.Reader
	if body != "" {
		reader = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, "http://127.0.0.1:8080"+path, reader)
	req.RemoteAddr = "127.0.0.1:12345"
	req.Header.Set("Authorization", "Bearer "+testToken)
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, req)
	return rec
}

func assert503Error(t *testing.T, rec *httptest.ResponseRecorder, wantCode, wantMessage string) {
	t.Helper()
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503; body=%s", rec.Code, rec.Body.String())
	}
	var parsed struct {
		Error struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			Retryable bool   `json:"retryable"`
		} `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &parsed); err != nil {
		t.Fatalf("decode error envelope: %v (%s)", err, rec.Body.String())
	}
	if parsed.Error.Code != wantCode || parsed.Error.Message != wantMessage || parsed.Error.Retryable {
		t.Fatalf("error envelope = %+v, want code=%q message=%q retryable=false", parsed.Error, wantCode, wantMessage)
	}
}

func TestOSSRuntimeUnconfigured503HotSwapAndClearLifecycle(t *testing.T) {
	t.Parallel()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer conn.CloseNow()
		_, _, _ = conn.Read(r.Context())
	}))
	t.Cleanup(upstream.Close)

	h := newOSSTestHarness(t, upstream.URL)

	// 1. Initially unconfigured: every OpenRouter and Gemini surface returns 503.
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/v1/inference/models"},
		{http.MethodPost, "/v1/inference/chat"},
		{http.MethodPost, "/v1/inference/decisions"},
		{http.MethodGet, "/v1/media/models"},
		{http.MethodPost, "/v1/media/images"},
		{http.MethodPost, "/v1/media/audio"},
		{http.MethodPost, "/v1/media/transcribe"},
	} {
		rec := h.doLoopback(t, tc.method, tc.path, `{}`)
		assert503Error(t, rec, "inference_unavailable", "OpenRouter API key is not configured.")
	}
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/v1/voice/live"},
		{http.MethodPost, "/v1/voice/preview"},
	} {
		rec := h.doLoopback(t, tc.method, tc.path, `{"voice":"Puck"}`)
		assert503Error(t, rec, "voice_not_configured", "Gemini API key is not configured.")
	}

	assert503Error(t, h.doLoopback(t, http.MethodGet, "/v1/dictation/live", ""),
		"voice_not_configured", "Add an OpenRouter or Google Gemini API key to use dictation.")

	// 2. Hot-swap both keys via loopback PUT /v1/oss/providers.
	putRec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", `{"gemini_api_key":"gem-key-v1","openrouter_api_key":"or-key-v1"}`)
	if putRec.Code != http.StatusOK {
		t.Fatalf("PUT status = %d: %s", putRec.Code, putRec.Body.String())
	}
	if modelsRec := h.doLoopback(t, http.MethodGet, "/v1/inference/models", ""); modelsRec.Code != http.StatusOK || !bytes.Contains(modelsRec.Body.Bytes(), []byte("or-key-v1")) {
		t.Fatalf("inference models after hot-swap = %d %s", modelsRec.Code, modelsRec.Body.String())
	}
	if mediaRec := h.doLoopback(t, http.MethodGet, "/v1/media/models", ""); mediaRec.Code != http.StatusOK {
		t.Fatalf("media models after hot-swap = %d %s", mediaRec.Code, mediaRec.Body.String())
	}
	if previewRec := h.doLoopback(t, http.MethodPost, "/v1/voice/preview", `{"voice":"Puck"}`); previewRec.Code != http.StatusOK {
		t.Fatalf("voice preview after hot-swap = %d %s", previewRec.Code, previewRec.Body.String())
	}

	// Verify live WebSocket upgrade works once Gemini key is configured.
	srv := httptest.NewServer(h.router)
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	wsConn, _, err := websocket.Dial(ctx, srv.URL+"/v1/dictation/live", &websocket.DialOptions{
		HTTPHeader: http.Header{"Authorization": {"Bearer " + testToken}},
	})
	if err != nil {
		t.Fatalf("dictation websocket dial after Gemini hot-swap failed: %v", err)
	}
	_ = wsConn.CloseNow()

	// 3. Rotate OpenRouter key -> new gateway serves immediately and old gateway drains & stops.
	h.mu.Lock()
	oldGW := h.gateways["or-key-v1"]
	h.mu.Unlock()
	if rotRec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", `{"gemini_api_key":"gem-key-v1","openrouter_api_key":"or-key-v2"}`); rotRec.Code != http.StatusOK {
		t.Fatalf("rotate PUT status = %d", rotRec.Code)
	}
	if modelsRec := h.doLoopback(t, http.MethodGet, "/v1/inference/models", ""); !bytes.Contains(modelsRec.Body.Bytes(), []byte("or-key-v2")) {
		t.Fatalf("expected rotated key model, got %s", modelsRec.Body.String())
	}
	time.Sleep(40 * time.Millisecond)
	_, stopErr := oldGW.Chat(context.Background(), inference.Owner{UserID: "user_osslocal"}, inference.ChatRequest{
		Model: "openrouter:anthropic/or-key-v1", Messages: []inference.Message{{Role: inference.RoleUser, Content: "hi"}},
	})
	if stopErr == nil {
		t.Fatal("expected replaced gateway to be stopped after drain grace")
	}

	// 4. Clear both keys -> endpoints return 503 immediately.
	clearRec := h.doLoopback(t, http.MethodPut, "/v1/oss/providers", `{"gemini_api_key":"","openrouter_api_key":""}`)
	if clearRec.Code != http.StatusOK {
		t.Fatalf("clear PUT status = %d: %s", clearRec.Code, clearRec.Body.String())
	}
	assert503Error(t, h.doLoopback(t, http.MethodGet, "/v1/inference/models", ""), "inference_unavailable", "OpenRouter API key is not configured.")
	assert503Error(t, h.doLoopback(t, http.MethodPost, "/v1/voice/preview", `{"voice":"Puck"}`), "voice_not_configured", "Gemini API key is not configured.")
}

func TestOSSRuntimeRejectsNonLoopbackReboundHostAndUnauthenticatedPut(t *testing.T) {
	t.Parallel()
	h := newOSSTestHarness(t, "http://127.0.0.1:9")

	nonLoopReq := httptest.NewRequest(http.MethodGet, "http://127.0.0.1:8080/v1/inference/models", nil)
	nonLoopReq.RemoteAddr = "192.168.1.50:9000"
	nonLoopReq.Header.Set("Authorization", "Bearer "+testToken)
	nonLoopRec := httptest.NewRecorder()
	h.router.ServeHTTP(nonLoopRec, nonLoopReq)
	if nonLoopRec.Code != http.StatusForbidden || !strings.Contains(nonLoopRec.Body.String(), "OSS mode accepts loopback requests only.") {
		t.Fatalf("non-loopback router status=%d body=%s, want 403", nonLoopRec.Code, nonLoopRec.Body.String())
	}

	reboundReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:8080/v1/oss/providers",
		strings.NewReader(`{"gemini_api_key":"gem","openrouter_api_key":"or"}`))
	reboundReq.RemoteAddr = "127.0.0.1:12345"
	reboundReq.Host = "evil.com:8080"
	reboundReq.Header.Set("Authorization", "Bearer "+testToken)
	reboundReq.Header.Set("Content-Type", "application/json")
	reboundRec := httptest.NewRecorder()
	h.router.ServeHTTP(reboundRec, reboundReq)
	if reboundRec.Code != http.StatusForbidden {
		t.Fatalf("DNS-rebound Host status=%d body=%s, want 403", reboundRec.Code, reboundRec.Body.String())
	}

	noBearerReq := httptest.NewRequest(http.MethodPut, "http://127.0.0.1:8080/v1/oss/providers",
		strings.NewReader(`{"gemini_api_key":"gem","openrouter_api_key":"or"}`))
	noBearerReq.RemoteAddr = "127.0.0.1:12345"
	noBearerReq.Header.Set("Content-Type", "application/json")
	noBearerRec := httptest.NewRecorder()
	h.router.ServeHTTP(noBearerRec, noBearerReq)
	if noBearerRec.Code != http.StatusUnauthorized {
		t.Fatalf("missing bearer PUT status=%d body=%s, want 401", noBearerRec.Code, noBearerRec.Body.String())
	}
}
