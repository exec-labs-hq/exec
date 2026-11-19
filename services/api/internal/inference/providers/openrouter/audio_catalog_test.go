package openrouter

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
)

func loadAudioFixture(t *testing.T) map[string]json.RawMessage {
	t.Helper()
	raw, err := os.ReadFile("testdata/audio_models.json")
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var out map[string]json.RawMessage
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}
	return out
}

func TestOpenRouterAudioCatalogMappingAndCache(t *testing.T) {
	fixtures := loadAudioFixture(t)
	var hits atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path != "/api/v1/models" {
			http.NotFound(w, r)
			return
		}
		mod := r.URL.Query().Get("output_modalities")
		payload, ok := fixtures[mod]
		if !ok {
			http.Error(w, "unknown modality", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(payload)
	}))
	t.Cleanup(server.Close)

	client, err := New(Config{APIKey: "test-key", BaseURL: server.URL, HTTPClient: server.Client(), CatalogTTL: 10 * time.Minute})
	if err != nil {
		t.Fatal(err)
	}

	// Music catalog: filters to google/lyria-*, extracts provider-stated price, rejects unpriced.
	music, err := client.MediaModels(context.Background(), inference.MediaKindMusic)
	if err != nil {
		t.Fatalf("music models: %v", err)
	}
	byRef := map[string]inference.MediaModel{}
	for _, m := range music {
		byRef[m.Ref] = m
	}
	if _, hasGPT := byRef["openai/gpt-audio"]; hasGPT {
		t.Fatal("music catalog must filter to google/lyria-*")
	}
	pro, ok := byRef["google/lyria-3-pro-preview"]
	if !ok || pro.Price.RateUSD != "0.08" || pro.Price.Estimate != "exact" || pro.Params["length_s"].Min == nil || *pro.Params["length_s"].Max != 180 {
		t.Fatalf("pro music model = %+v", pro)
	}
	clip, ok := byRef["google/lyria-3-clip-preview"]
	if !ok || clip.Price.RateUSD != "0.04" || *clip.Params["length_s"].Min != 30 || *clip.Params["length_s"].Max != 30 {
		t.Fatalf("clip music model = %+v", clip)
	}
	unpriced, ok := byRef["google/lyria-3-unpriced-preview"]
	if !ok || unpriced.Price.Estimate != "unavailable" || unpriced.Price.RateUSD != "" {
		t.Fatalf("unpriced music model must be unavailable: %+v", unpriced)
	}

	// Second call hits 10-minute cache without hitting upstream again.
	beforeHits := hits.Load()
	if _, err := client.MediaModels(context.Background(), inference.MediaKindMusic); err != nil {
		t.Fatal(err)
	}
	if hits.Load() != beforeHits {
		t.Fatalf("expected cached music catalog, hits went %d -> %d", beforeHits, hits.Load())
	}

	// SFX catalog uses music models marked experimental.
	sfx, err := client.MediaModels(context.Background(), inference.MediaKindSFX)
	if err != nil || len(sfx) == 0 || !sfx[0].Experimental || sfx[0].Kind != inference.MediaKindSFX {
		t.Fatalf("sfx models = %+v err=%v", sfx, err)
	}

	// Voice catalog: upstream voices + curated fallback (Fish) + speed/instructions + unpriced refusal.
	voice, err := client.MediaModels(context.Background(), inference.MediaKindVoice)
	if err != nil {
		t.Fatalf("voice models: %v", err)
	}
	vByRef := map[string]inference.MediaModel{}
	for _, m := range voice {
		vByRef[m.Ref] = m
	}
	gemini := vByRef["google/gemini-3.8-flash-tts"]
	if gemini.Price.Estimate == "unavailable" || len(gemini.Params["voice"].Values) == 0 || gemini.Params["speed"].Type != "range" || gemini.Params["instructions"].Type != "text" {
		t.Fatalf("gemini tts = %+v", gemini)
	}
	fish := vByRef["fish-audio/s2.1-pro"]
	if fish.Price.RateUSD != "0.000015" || len(fish.Params["voice"].Values) == 0 {
		t.Fatalf("fish tts curated voices/price = %+v", fish)
	}
	unpricedVoice := vByRef["acme/unpriced-tts"]
	if unpricedVoice.Price.Estimate != "unavailable" {
		t.Fatalf("unpriced voice must be unavailable: %+v", unpricedVoice)
	}

	// Transcribe catalog: curated list only.
	stt, err := client.MediaModels(context.Background(), inference.MediaKindTranscribe)
	if err != nil {
		t.Fatalf("transcribe models: %v", err)
	}
	if len(stt) != 2 {
		t.Fatalf("expected 2 curated transcribe models, got %d: %+v", len(stt), stt)
	}
	for _, m := range stt {
		if m.Ref != "openai/whisper-large-v3" && m.Ref != "elevenlabs/scribe-v2" {
			t.Fatalf("unexpected transcribe model %q", m.Ref)
		}
		if m.Price.Estimate == "unavailable" || m.Price.RateUSD == "" {
			t.Fatalf("missing transcribe price on %+v", m)
		}
	}
}
