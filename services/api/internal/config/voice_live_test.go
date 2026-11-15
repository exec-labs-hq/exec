package config

import "testing"

func TestGeminiVoiceCredentials(t *testing.T) {
	for _, key := range []string{"GOOGLE_GEMINI_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY"} {
		t.Setenv(key, "")
	}
	if Load().Inference.GeminiAPIKey != "" {
		t.Fatal("Gemini voice must stay unconfigured without a Google credential")
	}
	t.Setenv("OPENAI_API_KEY", "openai-test")
	if Load().Inference.GeminiAPIKey != "" {
		t.Fatal("the OpenAI key must never be sent to Gemini")
	}
	for _, key := range []string{"GOOGLE_API_KEY", "GEMINI_API_KEY", "GOOGLE_GEMINI_API_KEY"} {
		t.Setenv(key, key+"-test")
		if got := Load().Inference.GeminiAPIKey; got != key+"-test" {
			t.Fatalf("credential precedence chose the wrong variable for %s", key)
		}
	}
}
