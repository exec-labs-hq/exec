package voicelive

import (
	"strings"
	"testing"
	"time"
)

func TestGeminiSetupIsRebuiltAndSentWithTheKeyInAHeader(t *testing.T) {
	g := newGemini(t)
	geminiSessionStarted(t, g, geminiStartFrame)
	setup := g.waitFor(1)[0]["setup"].(map[string]any)
	if g.key != "gm-server-secret" || strings.Contains(g.url, "gm-server-secret") {
		t.Fatalf("key header = %q url = %q", g.key, g.url)
	}
	if setup["model"] != "models/gemini-3.8-live" {
		t.Fatalf("model = %v", setup["model"])
	}
	voice := setup["generationConfig"].(map[string]any)["speechConfig"].(map[string]any)["voiceConfig"].(map[string]any)["prebuiltVoiceConfig"].(map[string]any)["voiceName"]
	if voice != "Puck" {
		t.Fatalf("default voice = %v", voice)
	}
	instruction := setup["systemInstruction"].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"]
	if instruction != "be warm" {
		t.Fatalf("delegate-only instructions leaked: %v", instruction)
	}
	decl := setup["tools"].([]any)[0].(map[string]any)["functionDeclarations"].([]any)[0].(map[string]any)
	if decl["name"] != "open_tab" || decl["behavior"] != "NON_BLOCKING" {
		t.Fatalf("declaration = %v", decl)
	}
	for _, k := range []string{"inputAudioTranscription", "outputAudioTranscription"} {
		if len(setup[k].(map[string]any)) != 0 {
			t.Fatalf("%s must be empty (wordTimestamp is refused): %v", k, setup[k])
		}
	}
	if setup["realtimeInputConfig"].(map[string]any)["interimTranscriptTimestampEnabled"] != true {
		t.Fatalf("setup = %v", setup)
	}
}

func TestGeminiRefusesUnknownModelVoiceAndHostedTools(t *testing.T) {
	for name, start := range map[string]string{
		"legacy voice": `{"type":"session.start","session":{"audio":{"output":{"voice":"marin"}}}}`,
		"legacy model": `{"type":"session.start","session":{"model":"gpt-live-1"}}`,
		"hosted tool":  `{"type":"session.start","session":{"tools":[{"type":"mcp","name":"x","description":"d","parameters":{}}]}}`,
	} {
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := dial(t, relayFor(t, &fakeUpstream{server: g.server}, func(c *Config) { c.Provider = ProviderGemini }))
			send(t, conn, ctx, start)
			if f := read(t, conn, ctx); f["error"].(map[string]any)["code"] != "invalid_start" {
				t.Fatalf("frame = %v", f)
			}
			time.Sleep(30 * time.Millisecond)
			if g.connections() != 0 {
				t.Fatal("a refused start reached upstream")
			}
		})
	}
}

func TestGeminiAudioMuteAndUsageCountOnlyAcceptedPCM(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(48000)+`"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(48000)+`"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.unmute"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(24000)+`"}`)
	got := g.waitFor(4)
	audio := got[1]["realtimeInput"].(map[string]any)["audio"].(map[string]any)
	if audio["mimeType"] != "audio/pcm;rate=24000" {
		t.Fatalf("audio = %v", audio)
	}
	if got[2]["realtimeInput"].(map[string]any)["audioStreamEnd"] != true || got[3]["realtimeInput"].(map[string]any)["audio"] == nil {
		t.Fatalf("frames = %v", got[2:])
	}
	if g.count() != 4 {
		t.Fatal("muted audio reached upstream")
	}
	send(t, conn, ctx, `{"type":"session.close"}`)
	closed := read(t, conn, ctx)
	if closed["type"] != "session.closed" || closed["usage"].(map[string]any)["seconds"] != 1.5 {
		t.Fatalf("closed = %v", closed)
	}
}

func TestGeminiOutputAudioAndTranscriptsUseTheirOwnClocks(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+b64(96000)+`"}`)
	g.waitFor(2)
	g.push(`{"serverContent":{"inputTranscription":{"text":"hi"}}}`)
	in := read(t, conn, ctx)
	if in["type"] != "session.input_transcript.delta" || in["end_ms"] != float64(2000) || in["offset_source"] != "pcm_clock" {
		t.Fatalf("input = %v", in)
	}
	g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + b64(24000) + `"}}]},` +
		`"outputTranscription":{"text":"hello"}}}`)
	if f := read(t, conn, ctx); f["type"] != "session.output_audio.delta" {
		t.Fatalf("frame = %v", f)
	}
	out := read(t, conn, ctx)
	if out["end_ms"] != float64(500) || out["offset_source"] != "pcm_clock" {
		t.Fatalf("output = %v", out)
	}
	g.push(`{"serverContent":{"outputTranscription":{"text":"x","startOffset":"0.5s","endOffset":"0.75s"}}}`)
	exact := read(t, conn, ctx)
	if exact["offset_source"] != "provider" || exact["start_ms"] != float64(500) {
		t.Fatalf("monotonic provider offsets expected, got %v", exact)
	}
}

func TestGeminiNativeToolCallsCancelAndDedupe(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	call := `{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{"url":"x"}},{"id":"c2","name":"open_tab","args":{}}]}}`
	g.push(call)
	var types []string
	for i := 0; i < 7; i++ {
		f := read(t, conn, ctx)
		types = append(types, f["event"].(map[string]any)["type"].(string))
	}
	want := "response.output_item.added response.function_call_arguments.delta response.output_item.done"
	if strings.Join(types[:3], " ") != want || types[6] != "response.completed" {
		t.Fatalf("events = %v", types)
	}
	g.push(call) // a repeat must not run again
	g.push(`{"toolCall":{"functionCalls":[{"id":"bad","name":"rm_rf","args":{}}]}}`)
	refusal := g.waitFor(2)[1]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)
	if refusal["id"] != "bad" || refusal["name"] != "rm_rf" {
		t.Fatalf("refusal = %v", refusal)
	}
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"c1","output":"ok"}}`)
	send(t, conn, ctx, `{"type":"response.create"}`)
	g.push(`{"toolCallCancellation":{"ids":["c2","zzz"]}}`)
	cancelled := read(t, conn, ctx)
	if cancelled["type"] != "session.tool_call.cancelled" || len(cancelled["call_ids"].([]any)) != 1 {
		t.Fatalf("cancelled = %v", cancelled)
	}
	frames := g.waitFor(3)
	answers := frames[2]["toolResponse"].(map[string]any)["functionResponses"].([]any)
	if len(answers) != 1 || answers[0].(map[string]any)["id"] != "c1" || answers[0].(map[string]any)["name"] != "open_tab" {
		t.Fatalf("answers = %v", answers)
	}
	time.Sleep(30 * time.Millisecond)
	if g.count() != 3 {
		t.Fatalf("response.create or a repeat sent extra frames: %d", g.count())
	}
}

func TestGeminiNarrationWaitsForTurnCompleteAndThinkingStaysSilent(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"t1","content":"  "}`)
	send(t, conn, ctx, `{"type":"session.instructions.append","event_id":"i1","content":"be brief"}`)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"c1","content":"Done with the tab."}`)
	for _, id := range []string{"t1", "i1", "c1"} {
		if f := read(t, conn, ctx); f["client_event_id"] != id {
			t.Fatalf("ack = %v", f)
		}
	}
	time.Sleep(30 * time.Millisecond)
	if g.count() != 1 {
		t.Fatal("narration or context was sent during a generation")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	prompt := g.waitFor(2)[1]["clientContent"].(map[string]any)
	text := prompt["turns"].([]any)[0].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"].(string)
	if prompt["turnComplete"] != true || !strings.Contains(text, "Done with the tab.") || !strings.Contains(text, "be brief") {
		t.Fatalf("prompt = %v", prompt)
	}
}

func TestGeminiInterruptionDropsQueuedNarration(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"c1","content":"stale"}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"interrupted":true}}`)
	if f := read(t, conn, ctx); f["type"] != "session.interrupted" {
		t.Fatalf("frame = %v", f)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx) // usage
	time.Sleep(30 * time.Millisecond)
	if g.count() != 1 {
		t.Fatal("stale narration was spoken after an interruption")
	}
}

func TestGeminiResumesOnceWithTheHandleAndCancelsOpenCalls(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"sessionResumptionUpdate":{"newHandle":"h1","resumable":true}}`)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	g.push(`{"goAway":{"timeLeft":"1.2s"}}`)
	if f := read(t, conn, ctx); f["type"] != "session.tool_call.cancelled" {
		t.Fatalf("frame = %v", f)
	}
	deadline := time.Now().Add(3 * time.Second)
	for g.connections() < 2 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	setup := g.waitFor(2)[1]["setup"].(map[string]any)
	if setup["sessionResumption"].(map[string]any)["handle"] != "h1" {
		t.Fatalf("setup = %v", setup)
	}
	g.push(`{"setupComplete":{}}`)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	if f := read(t, conn, ctx); f["type"] != "session.usage.updated" {
		t.Fatalf("a second session.started or other frame arrived: %v", f)
	}
}

func TestGeminiResumeAnswersRetiredCallsWithAFailureAfterSetup(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"sessionResumptionUpdate":{"newHandle":"h1","resumable":true}}`)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	g.push(`{"goAway":{"timeLeft":"1.2s"}}`)
	read(t, conn, ctx) // cancelled
	g.waitFor(2)
	g.push(`{"setupComplete":{}}`)
	answer := g.waitFor(3)[2]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)
	if answer["id"] != "c1" || answer["name"] != "open_tab" {
		t.Fatalf("answer = %v", answer)
	}
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	time.Sleep(30 * time.Millisecond)
	if g.count() != 3 {
		t.Fatal("a retired call was answered twice or replayed")
	}
}

func TestGeminiWithoutAHandleEndsCleanlyWhenUpstreamDrops(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.dropLatest()
	closed := read(t, conn, ctx)
	if closed["type"] != "session.closed" || closed["reason"] != "upstream_closed" {
		t.Fatalf("closed = %v", closed)
	}
}

func TestGeminiProviderErrorEndsTheSessionWithAGenericError(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"error":{"code":429,"message":"gm-server-secret internal"}}`)
	f := read(t, conn, ctx)
	if f["type"] != "error" || f["error"].(map[string]any)["code"] != "provider_error" ||
		strings.Contains(strings.ToLower(marshalString(f)), "secret") {
		t.Fatalf("frame = %v", f)
	}
	if c := read(t, conn, ctx); c["type"] != "session.closed" {
		t.Fatalf("frame = %v", c)
	}
}

func marshalString(v any) string { return string(marshal(v)) }

func TestNewRejectsAnUnknownProviderAndDefaultsGemini(t *testing.T) {
	if _, err := New(Config{APIKey: "k", Provider: "other"}); err == nil {
		t.Fatal("unknown provider accepted")
	}
	r, err := New(Config{APIKey: "k", Provider: ProviderGemini})
	if err != nil || r.cfg.Model != GeminiModel || r.cfg.UpstreamURL != GeminiUpstreamURL || len(r.cfg.AllowedVoices) != 10 {
		t.Fatalf("defaults = %+v, %v", r.cfg, err)
	}
}
