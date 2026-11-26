package inference

import (
	"strings"
	"testing"
)

func floatPtr(v float64) *float64 { return &v }
func intPtr(v int) *int           { return &v }
func boolPtr(v bool) *bool        { return &v }

func TestEstimateAudioValidatesParamsAndRefusesUnknownPrice(t *testing.T) {
	proMusic := MediaModel{
		Ref:  "openrouter:google/lyria-3-pro-preview",
		Kind: MediaKindMusic,
		Params: map[string]MediaParameter{
			"length_s":     {Type: "range", Min: floatPtr(5), Max: floatPtr(180), Default: "60"},
			"instrumental": {Type: "boolean", Default: "true"},
		},
		Price: MediaPrice{Unit: "song", RateUSD: "0.08", RateUnit: "song", Estimate: "exact"},
	}
	clipMusic := MediaModel{
		Ref:  "openrouter:google/lyria-3-clip-preview",
		Kind: MediaKindMusic,
		Params: map[string]MediaParameter{
			"length_s":     {Type: "range", Min: floatPtr(30), Max: floatPtr(30), Default: "30"},
			"instrumental": {Type: "boolean", Default: "true"},
		},
		Price: MediaPrice{Unit: "clip", RateUSD: "0.04", RateUnit: "clip", Estimate: "exact"},
	}

	req := AudioRequest{Kind: MediaKindMusic, Model: proMusic.Ref, Prompt: "calm piano"}
	est, err := EstimateAudio(&req, proMusic)
	if err != nil || est != "0.08" || req.Params.LengthS == nil || *req.Params.LengthS != 60 {
		t.Fatalf("pro estimate = %q err=%v params=%+v", est, err, req.Params)
	}

	badClip := AudioRequest{Kind: MediaKindMusic, Model: clipMusic.Ref, Prompt: "calm piano", Params: AudioParams{LengthS: intPtr(60)}}
	if _, err := EstimateAudio(&badClip, clipMusic); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("expected clip 60s refusal, got %v", err)
	}

	unpriced := proMusic
	unpriced.Price = MediaPrice{Unit: "song", Estimate: "unavailable"}
	req2 := AudioRequest{Kind: MediaKindMusic, Model: unpriced.Ref, Prompt: "calm piano"}
	if _, err := EstimateAudio(&req2, unpriced); AsError(err).Kind != KindModelUnavailable {
		t.Fatalf("unknown price must refuse with KindModelUnavailable, got %v", err)
	}

	voiceModel := MediaModel{
		Ref:  "openrouter:elevenlabs/eleven-v4-turbo",
		Kind: MediaKindVoice,
		Params: map[string]MediaParameter{
			"voice":        {Type: "enum", Values: []string{"george", "sarah"}, Default: "george"},
			"speed":        {Type: "range", Min: floatPtr(0.5), Max: floatPtr(2.0), Default: "1"},
			"instructions": {Type: "text"},
		},
		Price: MediaPrice{Unit: "character", RateUSD: "0.00004", RateUnit: "character", Estimate: "exact"},
	}
	vReq := AudioRequest{Kind: MediaKindVoice, Model: voiceModel.Ref, Text: strings.Repeat("a", 100), Params: AudioParams{Voice: "sarah", Speed: floatPtr(1.25)}}
	vEst, err := EstimateAudio(&vReq, voiceModel)
	if err != nil || vEst != "0.004" {
		t.Fatalf("voice estimate = %q err=%v", vEst, err)
	}
	badVoice := AudioRequest{Kind: MediaKindVoice, Model: voiceModel.Ref, Text: "hi", Params: AudioParams{Voice: "unknown"}}
	if _, err := EstimateAudio(&badVoice, voiceModel); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("invalid voice enum = %v", err)
	}
	badSpeed := AudioRequest{Kind: MediaKindVoice, Model: voiceModel.Ref, Text: "hi", Params: AudioParams{Speed: floatPtr(3.0)}}
	if _, err := EstimateAudio(&badSpeed, voiceModel); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("invalid speed = %v", err)
	}
}

func TestAudioRequestValidateRejectsWrongKindAndBounds(t *testing.T) {
	if err := (AudioRequest{Kind: MediaKind("video"), Model: "m", Prompt: "p"}).Validate(); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("video kind must be refused: %v", err)
	}
	if err := (AudioRequest{Kind: MediaKindMusic, Model: "m", Prompt: strings.Repeat("x", 2001)}).Validate(); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("music prompt >2000 must fail: %v", err)
	}
	if err := (AudioRequest{Kind: MediaKindVoice, Model: "m", Text: strings.Repeat("x", 5001)}).Validate(); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("voice text >5000 must fail: %v", err)
	}
	if err := (AudioRequest{Kind: MediaKindVoice, Model: "m", Prompt: "wrong", Text: "ok"}).Validate(); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("prompt on voice must fail: %v", err)
	}
	if err := (AudioRequest{Kind: MediaKindMusic, Model: "m", Prompt: "ok", Text: "wrong", Params: AudioParams{Instrumental: boolPtr(true)}}).Validate(); AsError(err).Kind != KindInvalidRequest {
		t.Fatalf("text on music must fail: %v", err)
	}
}

func TestUsageUnitsSecondsAndCharacters(t *testing.T) {
	var u Usage
	u.Add(MeterAudioSeconds, UnitSeconds, 60, "")
	u.Add(MeterInputCharacters, UnitCharacters, 240, "")
	if u.Quantity(MeterAudioSeconds) != 60 || u.Quantity(MeterInputCharacters) != 240 {
		t.Fatalf("usage meters = %+v", u.Meters)
	}
	if u.Meters[0].Unit != UnitSeconds || u.Meters[1].Unit != UnitCharacters {
		t.Fatalf("unexpected units: %+v", u.Meters)
	}
}
