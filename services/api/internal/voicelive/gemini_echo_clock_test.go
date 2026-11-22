package voicelive

import "testing"

func TestGeminiSetupPinsEnglishSpeechAndLowSensitivityVAD(t *testing.T) {
	g := newGemini(t)
	geminiSessionStarted(t, g, geminiStartFrame)
	setup := g.waitFor(1)[0]["setup"].(map[string]any)

	speech := setup["generationConfig"].(map[string]any)["speechConfig"].(map[string]any)
	if speech["languageCode"] != "en-US" {
		t.Fatalf("speechConfig.languageCode = %v, want en-US", speech["languageCode"])
	}

	rtCfg := setup["realtimeInputConfig"].(map[string]any)
	aad, ok := rtCfg["automaticActivityDetection"].(map[string]any)
	if !ok {
		t.Fatalf("automaticActivityDetection missing in realtimeInputConfig: %v", rtCfg)
	}
	if aad["startOfSpeechSensitivity"] != "START_SENSITIVITY_LOW" ||
		aad["endOfSpeechSensitivity"] != "END_SENSITIVITY_LOW" ||
		aad["silenceDurationMs"] != float64(500) {
		t.Fatalf("automaticActivityDetection = %v", aad)
	}
}

func TestGeminiPcmClockSpeechStartAdvancesTranscriptSpanForBargeIn(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)

	// Turn 1: 2000ms of user input audio, transcribed without provider offsets (pcm_clock -> 0..2000ms).
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(96000)+`"}`)
	g.waitFor(2)
	g.push(`{"serverContent":{"inputTranscription":{"text":"Can I get today's date?"}}}`)
	first := read(t, conn, ctx)
	if first["end_ms"] != float64(2000) {
		t.Fatalf("first transcript = %v", first)
	}

	// Silence continues during model reply up to 3000ms of input PCM (replyStartedAtInputMs = 3000).
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(48000)+`"}`)
	g.waitFor(3)

	// User barges in at 3000ms -> client sends speech_started, then 500ms of speech (3000..3500ms):
	send(t, conn, ctx, `{"type":"session.input_audio.speech_started"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(24000)+`"}`)
	g.waitFor(4)

	g.push(`{"serverContent":{"inputTranscription":{"text":"stop"}}}`)
	barge := read(t, conn, ctx)
	if barge["start_ms"] != float64(3000) || barge["end_ms"] != float64(3500) {
		t.Fatalf("barge-in span = %v..%v, want 3000..3500 so TranscriptInterruption watermark 3000 confirms", barge["start_ms"], barge["end_ms"])
	}
}

func TestLateSpeechStoppedDuringModelAnswerDoesNotStallGoAwayOrQueue(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"start_barrier","content":"x"}`)
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"10s"}}`)
	// Upstream model starts answering before client's speech_stopped reaches the relay:
	g.push(audioFrame())
	read(t, conn, ctx)
	send(t, conn, ctx, speechStopped)
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"stop_barrier","content":"x"}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	waitConnections(t, g, 2)
}
