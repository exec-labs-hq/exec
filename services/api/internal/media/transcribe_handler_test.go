package media

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func buildMultipartAudio(t *testing.T, filename string, audio []byte, model, language string) (*bytes.Buffer, string) {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("audio", filename)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(audio); err != nil {
		t.Fatal(err)
	}
	if model != "" {
		_ = writer.WriteField("model", model)
	}
	if language != "" {
		_ = writer.WriteField("language", language)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return &body, writer.FormDataContentType()
}

func TestTranscribeHandlerHappyPathReplayAnd25MBLimit(t *testing.T) {
	var calls atomic.Int32
	ledger := &inferencetest.Ledger{}
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			if kind == inference.MediaKindTranscribe {
				return []inference.MediaModel{inferencetest.TranscribeModel()}, nil
			}
			return nil, nil
		},
		TranscribeFunc: func(_ context.Context, req inference.TranscribeRequest) (inference.TranscribeResult, error) {
			calls.Add(1)
			u := inference.Usage{Cost: "0.000015"}
			u.Add(inference.MeterAudioSeconds, inference.UnitSeconds, 2, "")
			return inference.TranscribeResult{
				ProviderRequestID: "stt-http-1",
				Model:             req.Model,
				Language:          "en",
				DurationS:         2.0,
				Words: []inference.TranscribeWord{
					{StartMS: 0, EndMS: 420, Text: "hello"},
					{StartMS: 500, EndMS: 950, Text: "world"},
				},
				Usage: u,
			}, nil
		},
	}
	server := newAudioMediaTestServer(t, fake, ledger)

	// Happy path + idempotent replay.
	wav := inferencetest.SilentWAV(2)
	for attempt := range 2 {
		body, ct := buildMultipartAudio(t, "clip.wav", wav, "openrouter:openai/whisper-large-v3", "en")
		req, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/transcribe", body)
		req.Header.Set("Content-Type", ct)
		req.Header.Set("Idempotency-Key", "transcribe-http-key-1")
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var out inference.TranscribeResponse
		err = json.NewDecoder(resp.Body).Decode(&out)
		resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK || out.Language != "en" || len(out.Words) != 2 || out.Words[1].EndMS != 950 {
			t.Fatalf("attempt %d status=%d out=%+v err=%v", attempt, resp.StatusCode, out, err)
		}
		if attempt == 1 && resp.Header.Get("Idempotency-Replayed") != "true" {
			t.Fatal("missing Idempotency-Replayed header on transcribe replay")
		}
	}
	if calls.Load() != 1 {
		t.Fatalf("transcribe provider called %d times on replay", calls.Load())
	}

	// Over 25 MiB cap is refused with 413 before reaching the provider.
	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	go func() {
		defer pw.Close()
		part, err := mw.CreateFormFile("audio", "huge.wav")
		if err != nil {
			return
		}
		_, _ = part.Write(inferencetest.SilentWAV(1)[:44])
		chunk := make([]byte, 64*1024)
		for written := 44; written < (25<<20)+1024; written += len(chunk) {
			if _, err := part.Write(chunk); err != nil {
				return
			}
		}
		_ = mw.WriteField("model", "openrouter:openai/whisper-large-v3")
		_ = mw.Close()
	}()
	reqBig, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/transcribe", pr)
	reqBig.Header.Set("Content-Type", mw.FormDataContentType())
	reqBig.Header.Set("Idempotency-Key", "transcribe-http-key-big")
	respBig, err := server.Client().Do(reqBig)
	if err != nil {
		t.Fatal(err)
	}
	respBig.Body.Close()
	if respBig.StatusCode != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversize transcribe status = %d, want 413", respBig.StatusCode)
	}
	if calls.Load() != 1 {
		t.Fatalf("oversize transcribe called provider: calls=%d", calls.Load())
	}
}

func TestModelsEndpointSupportsEveryAudioKindAndRejectsVideo(t *testing.T) {
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			switch kind {
			case inference.MediaKindMusic:
				return []inference.MediaModel{inferencetest.MusicModel()}, nil
			case inference.MediaKindVoice:
				return []inference.MediaModel{inferencetest.VoiceModel()}, nil
			case inference.MediaKindSFX:
				m := inferencetest.MusicModel()
				m.Kind = inference.MediaKindSFX
				m.Experimental = true
				return []inference.MediaModel{m}, nil
			case inference.MediaKindTranscribe:
				return []inference.MediaModel{inferencetest.TranscribeModel()}, nil
			default:
				return nil, nil
			}
		},
	}
	server := newAudioMediaTestServer(t, fake, &inferencetest.Ledger{})

	wantDefault := map[string]string{
		"music":      "openrouter:google/lyria-3-pro-preview",
		"voice":      "openrouter:google/gemini-3.8-flash-tts",
		"sfx":        "openrouter:google/lyria-3-pro-preview",
		"transcribe": "openrouter:openai/whisper-large-v3",
	}
	for kind, want := range wantDefault {
		resp, err := server.Client().Get(server.URL + "/v1/media/models?kind=" + kind)
		if err != nil {
			t.Fatal(err)
		}
		var cat MediaCatalog
		err = json.NewDecoder(resp.Body).Decode(&cat)
		resp.Body.Close()
		if err != nil || resp.StatusCode != http.StatusOK || cat.Default != want || len(cat.Models) != 1 {
			t.Fatalf("kind=%s status=%d cat=%+v err=%v", kind, resp.StatusCode, cat, err)
		}
	}

	// Video generation is deferred per D11: must reject with 400 invalid_request.
	resp, err := server.Client().Get(server.URL + "/v1/media/models?kind=video")
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || !strings.Contains(string(raw), "invalid_request") {
		t.Fatalf("kind=video status=%d body=%s", resp.StatusCode, raw)
	}
}

func TestTranscribeResolveAudioFormatPrefersMagicBytesOverFilenameExtension(t *testing.T) {
	var observedFormats []string
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.TranscribeModel()}, nil
		},
		TranscribeFunc: func(_ context.Context, req inference.TranscribeRequest) (inference.TranscribeResult, error) {
			observedFormats = append(observedFormats, req.Format)
			return inference.TranscribeResult{Language: "en", DurationS: 1, Words: []inference.TranscribeWord{}}, nil
		},
	}
	server := newAudioMediaTestServer(t, fake, &inferencetest.Ledger{})

	cases := []struct {
		key      string
		filename string
		payload  []byte
		want     string
	}{
		{"transcribe-magic-wav-as-mp3", "voice_note.mp3", inferencetest.SilentWAV(1), "wav"},
		{"transcribe-magic-m4a-as-mp3", "camera_clip.mp3", []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'M', '4', 'A', ' ', 0, 0, 0, 0}, "m4a"},
	}
	for _, tc := range cases {
		body, ct := buildMultipartAudio(t, tc.filename, tc.payload, "openrouter:openai/whisper-large-v3", "en")
		req, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/transcribe", body)
		req.Header.Set("Content-Type", ct)
		req.Header.Set("Idempotency-Key", tc.key)
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s: status = %d, want 200", tc.key, resp.StatusCode)
		}
	}
	if len(observedFormats) != 2 || observedFormats[0] != "wav" || observedFormats[1] != "m4a" {
		t.Fatalf("observed formats = %v, want [wav m4a]", observedFormats)
	}
}
