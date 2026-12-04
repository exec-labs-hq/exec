package voicelive

import (
	"slices"
	"strings"
	"testing"
)

func TestGeminiConfigAcceptsTheDefaultsAndTheSameModelSpelledWithAPrefix(t *testing.T) {
	for _, model := range []string{"", " ", GeminiModel, "models/" + GeminiModel} {
		got, voices, err := GeminiConfig(model, nil)
		if err != nil || got != GeminiModel || !slices.Equal(voices, GeminiVoices) {
			t.Fatalf("%q: %v %v %v", model, got, voices, err)
		}
	}
}

// The previous pin is still written by installed desktops and by .env files copied from the old
// example. Refusing it would break every call or stop the API at boot, so it maps to the new model.
func TestGeminiConfigMapsThePreviousPinOntoTheCurrentModel(t *testing.T) {
	for _, model := range []string{LegacyGeminiModel, "models/" + LegacyGeminiModel, " " + LegacyGeminiModel + " "} {
		got, _, err := GeminiConfig(model, nil)
		if err != nil || got != GeminiModel {
			t.Fatalf("%q: got %q, %v", model, got, err)
		}
	}
	if GeminiModel != "gemini-4-live" {
		t.Fatalf("the relay must serve gemini-4-live, got %q", GeminiModel)
	}
}

func TestAnOlderDesktopNamingThePreviousModelStillGetsTheCurrentOne(t *testing.T) {
	g := newGemini(t)
	geminiSessionStarted(t, g, `{"type":"session.start","session":{"model":"gemini-3.8-live"}}`)
	if model := g.waitFor(1)[0]["setup"].(map[string]any)["model"]; model != "models/gemini-4-live" {
		t.Fatalf("upstream model = %v, want models/gemini-4-live", model)
	}
}

func TestGeminiConfigRejectsLegacyAndForeignModelsWithAnActionableMessage(t *testing.T) {
	for _, model := range []string{"gpt-live-1", "gpt-realtime", "gemini-3.1-flash-live-preview"} {
		_, _, err := GeminiConfig(model, nil)
		if err == nil || !strings.Contains(err.Error(), "EXEC_LIVE_MODEL") || !strings.Contains(err.Error(), GeminiModel) {
			t.Fatalf("%s: %v", model, err)
		}
	}
	if _, err := New(Config{Provider: ProviderGemini, APIKey: "k", Model: "gpt-live-1"}); err == nil {
		t.Fatal("the relay must refuse a model the desktop would never be allowed to use")
	}
}

func TestGeminiConfigVoicePolicy(t *testing.T) {
	_, voices, err := GeminiConfig("", []string{"Kore", "Puck", "Kore"})
	if err != nil || !slices.Equal(voices, []string{"Kore", "Puck"}) {
		t.Fatalf("restricted allowlist: %v %v", voices, err)
	}
	for _, bad := range [][]string{{"Puck", "cedar"}, {"Kore"}, {"puck"}} {
		if _, _, err := GeminiConfig("", bad); err == nil || !strings.Contains(err.Error(), "EXEC_LIVE_ALLOWED_VOICES") {
			t.Fatalf("%v: %v", bad, err)
		}
	}
	// The returned list is the caller's own: mutating it cannot change the catalog.
	_, voices, _ = GeminiConfig("", nil)
	voices[0] = "x"
	if GeminiVoices[0] != "Puck" {
		t.Fatal("the shared catalog was aliased")
	}
}
