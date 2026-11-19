package openrouter

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"

	"github.com/exec/api/internal/inference"
)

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
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write(sseFixture)
		case "/api/v1/audio/speech":
			speechHits.Add(1)
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode speech body: %v", err)
			}
			if body["response_format"] != "mp3" || body["voice"] != "Kore" {
				t.Errorf("unexpected speech body: %+v", body)
			}
			w.Header().Set("Content-Type", "audio/mpeg")
			w.Header().Set("X-Generation-Id", "speech-gen-1")
			_, _ = w.Write([]byte("ID3\x03\x00\x00\x00\x00\x00\x00speech-bytes"))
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
	if !bytes.HasPrefix(vOut.Bytes(), []byte("ID3")) || vStream.ContentType() != "audio/mpeg" || vStream.Usage().Quantity(inference.MeterInputCharacters) != 11 || speechHits.Load() != 1 {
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
