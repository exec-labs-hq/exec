package media

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func newBoundedReadTimeoutServer(t *testing.T, readTimeout time.Duration, fake *inferencetest.Audio) (*http.Server, string) {
	t.Helper()
	reg, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Audio: fake, Transcribe: fake, MediaCatalog: fake})
	if err != nil {
		t.Fatal(err)
	}
	gw, err := inference.NewGateway(inference.GatewayConfig{
		Registry:    reg,
		Policy:      inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:*"}},
		Ledger:      &inferencetest.Ledger{},
		Idempotency: &inferencetest.IdempotencyStore{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gw.Stop)

	h := &Handler{Service: &Service{Gateway: gw}}
	mux := http.NewServeMux()
	wrap := func(fn http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			fn(w, r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user")))
		}
	}
	mux.HandleFunc("POST /v1/media/audio", wrap(h.Audio))
	mux.HandleFunc("POST /v1/media/transcribe", wrap(h.Transcribe))

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: mux, ReadTimeout: readTimeout}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })
	return srv, "http://" + ln.Addr().String()
}

func TestAudioHandlerAcceptsThree5MiBVoiceReferencesUnder24MiBLimit(t *testing.T) {
	refBytes := bytes.Repeat([]byte{0x41}, inference.MaxAudioReferenceBytes)
	copy(refBytes[:12], "RIFF\x24\x00\x00\x00WAVE")
	refB64 := base64.StdEncoding.EncodeToString(refBytes)

	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.VoiceModel()}, nil
		},
		Generate: func(_ context.Context, req inference.AudioRequest) (inference.AudioStream, error) {
			if len(req.InputReferences) != 3 {
				t.Errorf("got %d references, want 3", len(req.InputReferences))
			}
			return inferencetest.NewAudioStream("audio/wav", "google/gemini-3.8-flash-tts", "gen-voice-refs", inferencetest.SilentWAV(1), inference.Usage{}, nil), nil
		},
	}
	server := newAudioMediaTestServer(t, fake, &inferencetest.Ledger{})

	payload, err := json.Marshal(inference.AudioRequest{
		Kind:  inference.MediaKindVoice,
		Model: "openrouter:google/gemini-3.8-flash-tts",
		Text:  "Clone these three max-size voice references.",
		InputReferences: []inference.AudioReference{
			{MediaType: "audio/wav", B64: refB64},
			{MediaType: "audio/wav", B64: refB64},
			{MediaType: "audio/wav", B64: refB64},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(payload) <= 8<<20 || len(payload) >= audioRequestBytes {
		t.Fatalf("expected ~20 MiB payload between 8 MiB and 24 MiB, got %d bytes", len(payload))
	}

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/audio", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "voice-3x5mb-refs-0001")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("3x5MiB voice reference request status = %d, want 200", resp.StatusCode)
	}
}

func TestMediaUploadReadDeadlinesExtendServerTimeoutAndMapTimeoutAndCancel(t *testing.T) {
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			if kind == inference.MediaKindTranscribe {
				return []inference.MediaModel{inferencetest.TranscribeModel()}, nil
			}
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		TranscribeFunc: func(context.Context, inference.TranscribeRequest) (inference.TranscribeResult, error) {
			return inference.TranscribeResult{Language: "en", DurationS: 1, Words: []inference.TranscribeWord{}}, nil
		},
	}
	_, baseURL := newBoundedReadTimeoutServer(t, 50*time.Millisecond, fake)

	// 1. Slow upload exceeding server ReadTimeout (50ms) succeeds under extended uploadReadTimeout.
	bodyBuf, contentType := buildMultipartAudio(t, "clip.wav", inferencetest.SilentWAV(1), "openrouter:openai/whisper-large-v3", "en")
	pr, pw := io.Pipe()
	go func() {
		raw := bodyBuf.Bytes()
		mid := len(raw) / 2
		_, _ = pw.Write(raw[:mid])
		time.Sleep(110 * time.Millisecond)
		_, _ = pw.Write(raw[mid:])
		_ = pw.Close()
	}()
	reqSlow, _ := http.NewRequest(http.MethodPost, baseURL+"/v1/media/transcribe", pr)
	reqSlow.Header.Set("Content-Type", contentType)
	reqSlow.Header.Set("Idempotency-Key", "transcribe-slow-upload-1")
	respSlow, err := http.DefaultClient.Do(reqSlow)
	if err != nil {
		t.Fatalf("slow upload failed: %v", err)
	}
	respSlow.Body.Close()
	if respSlow.StatusCode != http.StatusOK {
		t.Fatalf("slow upload status = %d, want 200", respSlow.StatusCode)
	}

	// 2. Upload stalling past uploadReadTimeout maps to 504 timeout (retryable), never 400 invalid_request.
	prevUploadTimeout := uploadReadTimeout
	uploadReadTimeout = 60 * time.Millisecond
	defer func() { uploadReadTimeout = prevUploadTimeout }()

	stallR, stallW := io.Pipe()
	mw := multipart.NewWriter(stallW)
	go func() {
		part, _ := mw.CreateFormFile("audio", "stall.wav")
		_, _ = part.Write([]byte("RIFF\x24\x00\x00\x00WAVE"))
		time.Sleep(200 * time.Millisecond)
		_ = stallW.Close()
	}()
	reqTimeout, _ := http.NewRequest(http.MethodPost, baseURL+"/v1/media/transcribe", stallR)
	reqTimeout.Header.Set("Content-Type", mw.FormDataContentType())
	reqTimeout.Header.Set("Idempotency-Key", "transcribe-stall-timeout")
	respTimeout, err := http.DefaultClient.Do(reqTimeout)
	if err != nil {
		t.Fatalf("stalled upload request err: %v", err)
	}
	var errEnvelope struct {
		Error struct {
			Code      string `json:"code"`
			Retryable bool   `json:"retryable"`
		} `json:"error"`
	}
	_ = json.NewDecoder(respTimeout.Body).Decode(&errEnvelope)
	respTimeout.Body.Close()
	if respTimeout.StatusCode != http.StatusGatewayTimeout || errEnvelope.Error.Code != "timeout" || !errEnvelope.Error.Retryable {
		t.Fatalf("stalled upload status=%d body=%+v, want 504 timeout retryable", respTimeout.StatusCode, errEnvelope)
	}

	// 3. Canceled body read maps to KindCanceled, never KindInvalidRequest.
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if got := classifyBodyReadErr(canceledCtx, context.Canceled, ""); inference.AsError(got).Kind != inference.KindCanceled {
		t.Fatalf("canceled body read classified as %v, want KindCanceled", got)
	}
	if got := classifyBodyReadErr(context.Background(), strings.NewReader("{bad").UnreadByte(), ""); inference.AsError(got).Kind != inference.KindInvalidRequest {
		t.Fatalf("non-timeout malformed read classified as %v, want KindInvalidRequest", got)
	}
}
