package openrouter

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
)

var speechPCM = []byte{1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6, 0}

func TestOpenRouterGenerateAudioLyriaSSEAndSpeechPassthrough(t *testing.T) {
	sseFixture, err := os.ReadFile("testdata/lyria_sse.txt")
	if err != nil {
		t.Fatal(err)
	}
	var musicHits, speechHits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/chat/completions":
			musicHits.Add(1)
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode music body: %v", err)
			}
			if body["stream"] != true {
				t.Errorf("music stream must be true: %+v", body)
			}
			audioCfg, _ := body["audio"].(map[string]any)
			if audioCfg["format"] != "mp3" {
				t.Errorf("music payload must request supported mp3 format: %+v", body)
			}
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write(sseFixture)
		case "/api/v1/audio/speech":
			speechHits.Add(1)
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode speech body: %v", err)
			}
			// Gemini and HeyGen reject every other format, so speech is always requested as raw PCM.
			if body["response_format"] != "pcm" || body["voice"] != "Kore" {
				t.Errorf("unexpected speech body: %+v", body)
			}
			w.Header().Set("Content-Type", "audio/pcm;rate=44100;channels=1")
			w.Header().Set("X-Generation-Id", "speech-gen-1")
			_, _ = w.Write(speechPCM)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL, HTTPClient: server.Client()})
	if err != nil {
		t.Fatal(err)
	}

	len60 := 60
	inst := true
	mStream, err := client.GenerateAudio(context.Background(), inference.AudioRequest{
		Kind: inference.MediaKindMusic, Model: "google/lyria-3-pro-preview", Prompt: "calm guitar",
		Params: inference.AudioParams{LengthS: &len60, Instrumental: &inst},
	})
	if err != nil {
		t.Fatalf("music generate: %v", err)
	}
	var mOut bytes.Buffer
	if _, err := io.CopyBuffer(&mOut, mStream, make([]byte, 32*1024)); err != nil {
		t.Fatalf("music copy: %v", err)
	}
	_ = mStream.Close()
	if mOut.Len() != 96 || mStream.ContentType() != "audio/mpeg" || mStream.Usage().Cost != "0.08" || musicHits.Load() != 1 {
		t.Fatalf("music result len=%d ct=%q usage=%+v hits=%d", mOut.Len(), mStream.ContentType(), mStream.Usage(), musicHits.Load())
	}

	speed := 1.1
	vStream, err := client.GenerateAudio(context.Background(), inference.AudioRequest{
		Kind: inference.MediaKindVoice, Model: "google/gemini-3.8-flash-tts", Text: "Hello world",
		Params: inference.AudioParams{Voice: "Kore", Speed: &speed, Instructions: "warm"},
	})
	if err != nil {
		t.Fatalf("voice generate: %v", err)
	}
	var vOut bytes.Buffer
	if _, err := io.CopyBuffer(&vOut, vStream, make([]byte, 32*1024)); err != nil {
		t.Fatalf("voice copy: %v", err)
	}
	_ = vStream.Close()
	wav := vOut.Bytes()
	if len(wav) != 44+len(speechPCM) || string(wav[:4]) != "RIFF" || string(wav[8:12]) != "WAVE" ||
		binary.LittleEndian.Uint32(wav[24:28]) != 44100 || binary.LittleEndian.Uint16(wav[22:24]) != 1 ||
		binary.LittleEndian.Uint32(wav[40:44]) != uint32(len(speechPCM)) || !bytes.Equal(wav[44:], speechPCM) {
		t.Fatalf("voice must be a PCM WAV at the provider rate: % x", wav)
	}
	if vStream.ContentType() != "audio/wav" || vStream.Usage().Quantity(inference.MeterInputCharacters) != 11 || speechHits.Load() != 1 {
		t.Fatalf("voice result len=%d ct=%q usage=%+v hits=%d", vOut.Len(), vStream.ContentType(), vStream.Usage(), speechHits.Load())
	}
}

func TestOpenRouterAudioNeverRetriesPaidFailuresAndTranscribeMapsWords(t *testing.T) {
	var failHits, sttHits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/audio/speech":
			failHits.Add(1)
			http.Error(w, `{"error":{"message":"upstream exploded"}}`, http.StatusInternalServerError)
		case "/api/v1/audio/transcriptions":
			sttHits.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"language":"en","duration":3.5,"text":"hello world","words":[{"word":"hello","start":0.1,"end":0.5},{"word":"world","start":0.6,"end":1.2}],"usage":{"cost":0.00025,"seconds":3.5}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)

	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL, HTTPClient: server.Client()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.GenerateAudio(context.Background(), inference.AudioRequest{
		Kind: inference.MediaKindVoice, Model: "google/gemini-3.8-flash-tts", Text: "hello",
	}); inference.AsError(err).Kind != inference.KindUpstreamFailure {
		t.Fatalf("expected KindUpstreamFailure, got %v", err)
	}
	if failHits.Load() != 1 {
		t.Fatalf("paid audio call was retried: hits=%d", failHits.Load())
	}

	res, err := client.Transcribe(context.Background(), inference.TranscribeRequest{
		Model: "openai/whisper-large-v3", Format: "wav", Audio: []byte("RIFF\x24\x00\x00\x00WAVEfmt "),
	})
	if err != nil {
		t.Fatalf("transcribe: %v", err)
	}
	if res.Language != "en" || len(res.Words) != 2 || res.Words[0].StartMS != 100 || res.Words[1].EndMS != 1200 || res.Usage.Cost != "0.00025" || sttHits.Load() != 1 {
		t.Fatalf("transcribe result = %+v hits=%d", res, sttHits.Load())
	}
}

func TestOpenRouterAudioRejectsUnsupportedUpstreamFormatsAndAcceptsDesktopFormats(t *testing.T) {
	var mode atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch mode.Load() {
		case 1:
			w.Header().Set("Content-Type", "audio/ogg")
			_, _ = w.Write([]byte("OggS\x00\x02\x00\x00\x00\x00\x00\x00"))
		case 2:
			w.Header().Set("Content-Type", "audio/flac")
			_, _ = w.Write([]byte("fLaC\x00\x00\x00\x22"))
		case 3:
			// Disguised Ogg bytes behind an audio/mpeg header must still be rejected.
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write([]byte("OggS\x00\x02\x00\x00\x00\x00\x00\x00"))
		case 4:
			w.Header().Set("Content-Type", "audio/aac")
			_, _ = w.Write([]byte{0xff, 0xf1, 0x50, 0x80, 0x01, 0x3f, 0xfc, 0xaa})
		case 5:
			w.Header().Set("Content-Type", "audio/aiff")
			_, _ = w.Write([]byte("FORM\x00\x00\x00\x12AIFFCOMM"))
		}
	}))
	t.Cleanup(server.Close)

	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL, HTTPClient: server.Client()})
	if err != nil {
		t.Fatal(err)
	}
	req := inference.AudioRequest{Kind: inference.MediaKindMusic, Model: "google/lyria-3-pro-preview", Prompt: "pad"}

	for _, unsupported := range []int32{1, 2, 3} {
		mode.Store(unsupported)
		if _, err := client.GenerateAudio(context.Background(), req); inference.AsError(err).Kind != inference.KindBadResponse {
			t.Fatalf("mode %d: expected KindBadResponse for unsupported format, got %v", unsupported, err)
		}
	}

	mode.Store(4)
	aacStream, err := client.GenerateAudio(context.Background(), req)
	if err != nil || aacStream.ContentType() != "audio/aac" {
		t.Fatalf("aac stream ct=%v err=%v", aacStream, err)
	}
	_ = aacStream.Close()

	mode.Store(5)
	aiffStream, err := client.GenerateAudio(context.Background(), req)
	if err != nil || aiffStream.ContentType() != "audio/aiff" {
		t.Fatalf("aiff stream ct=%v err=%v", aiffStream, err)
	}
	_ = aiffStream.Close()
}
