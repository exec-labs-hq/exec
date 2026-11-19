package inference

import (
	"strings"
	"testing"
)

func TestBuildAudioPromptMusicAndSFX(t *testing.T) {
	instrumental, err := BuildAudioPrompt(MediaKindMusic, "warm acoustic guitar loop.", 60, true)
	if err != nil {
		t.Fatalf("music instrumental prompt: %v", err)
	}
	wantInst := "warm acoustic guitar loop. Instrumental, no vocals. Length about 60 seconds. Clean start and clean ending."
	if instrumental != wantInst {
		t.Fatalf("got %q, want %q", instrumental, wantInst)
	}

	withVocals, err := BuildAudioPrompt(MediaKindMusic, "upbeat indie pop", 30, false)
	if err != nil {
		t.Fatalf("music vocals prompt: %v", err)
	}
	wantVocals := "upbeat indie pop. With vocals. Length about 30 seconds. Clean start and clean ending."
	if withVocals != wantVocals {
		t.Fatalf("got %q, want %q", withVocals, wantVocals)
	}

	sfx, err := BuildAudioPrompt(MediaKindSFX, "rain hitting a tin roof", 10, true)
	if err != nil {
		t.Fatalf("sfx prompt: %v", err)
	}
	wantSFX := "Sound effect only, no music, no speech: rain hitting a tin roof. Length about 10 seconds."
	if sfx != wantSFX {
		t.Fatalf("got %q, want %q", sfx, wantSFX)
	}
}

func TestBuildAudioPromptRejectsInvalidInputs(t *testing.T) {
	if _, err := BuildAudioPrompt(MediaKindVoice, "hello", 10, true); err == nil {
		t.Fatal("expected voice kind to fail prompt builder")
	}
	if _, err := BuildAudioPrompt(MediaKindMusic, "   ", 30, true); err == nil {
		t.Fatal("expected blank prompt to fail")
	}
	if _, err := BuildAudioPrompt(MediaKindMusic, "drums", 0, true); err == nil {
		t.Fatal("expected zero length to fail")
	}
	if _, err := BuildAudioPrompt(MediaKindSFX, strings.Repeat("a", 2001), 10, true); err == nil {
		t.Fatal("expected oversized prompt to fail")
	}
}
