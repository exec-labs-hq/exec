package voicelive

import (
	"strconv"
	"strings"
	"testing"
	"time"
)

const explainStartFrame = `{"type":"session.start","session":{"delegation":{"type":"responses","responses":{"tools":[` +
	`{"type":"function","name":"open_tab","description":"d","parameters":{"type":"object"}},` +
	`{"type":"function","name":"explain","description":"d","parameters":{"type":"object"}}]}}}}`

func answer(id string) string {
	return `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"` + id + `","output":"ok"}}`
}

func TestGeminiAnsweredButHeldCallIsNotRerunAfterSeenEviction(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}},{"id":"c2","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 7; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, answer("c1")) // held for c2
	var flood []string
	for i := 0; i < maxSeenCalls+10; i++ {
		flood = append(flood, `{"id":"x`+strconv.Itoa(i)+`","name":"nope","args":{}}`)
	}
	g.push(`{"toolCall":{"functionCalls":[` + strings.Join(flood, ",") + `]}}`)
	g.waitFor(2)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	g.push(`{"serverContent":{"interrupted":true}}`)
	if f := read(t, conn, ctx); f["type"] != "session.interrupted" {
		t.Fatalf("a held, answered call was run a second time: %v", f)
	}
}

func TestGeminiResumeRetiresHeldAnswersAsWellAsRunningCalls(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"sessionResumptionUpdate":{"newHandle":"h1","resumable":true}}`)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}},{"id":"c2","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 7; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, answer("c1"))
	time.Sleep(30 * time.Millisecond)
	g.push(`{"goAway":{"timeLeft":"1.2s"}}`) // an open call holds rotation until the 200ms deadline
	cancelled := read(t, conn, ctx)
	if ids := cancelled["call_ids"].([]any); len(ids) != 2 {
		t.Fatalf("both the running and the held call must be cancelled: %v", cancelled)
	}
	g.waitFor(2)
	g.push(`{"setupComplete":{}}`)
	answers := g.waitFor(3)[2]["toolResponse"].(map[string]any)["functionResponses"].([]any)
	seen := map[string]string{}
	for _, a := range answers {
		seen[a.(map[string]any)["id"].(string)] = a.(map[string]any)["name"].(string)
	}
	if len(seen) != 2 || seen["c1"] != "open_tab" || seen["c2"] != "open_tab" {
		t.Fatalf("retired answers = %v", answers)
	}
}

func TestGeminiPendingAudioKeepsMuteBoundariesInOrder(t *testing.T) {
	g := newGemini(t)
	conn, ctx := openUnready(t, g)
	send(t, conn, ctx, appendAudio(pcm(1, 4800)))
	send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.unmute"}`)
	send(t, conn, ctx, appendAudio(pcm(2, 4800)))
	time.Sleep(50 * time.Millisecond)
	g.push(`{"setupComplete":{}}`)
	got := g.waitFor(4)
	rt := got[2]["realtimeInput"].(map[string]any)
	if audioData(got[1]) != pcm(1, 4800) || rt["audioStreamEnd"] != true || audioData(got[3]) != pcm(2, 4800) {
		t.Fatalf("order lost: %v", got[1:])
	}
}

func TestGeminiControlOnlyFloodBeforeReadyStaysBounded(t *testing.T) {
	g := newGemini(t)
	conn, ctx := openUnready(t, g)
	for i := 0; i < 1500; i++ {
		send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
		send(t, conn, ctx, `{"type":"session.input_audio.unmute"}`)
	}
	time.Sleep(100 * time.Millisecond)
	g.push(`{"setupComplete":{}}`)
	if f := read(t, conn, ctx); f["type"] != "session.started" {
		t.Fatalf("session ended by a control flood: %v", f)
	}
	time.Sleep(100 * time.Millisecond)
	if n := g.count(); n != 2 {
		t.Fatalf("want one audioStreamEnd after setup, got %d frames", n)
	}
}

func TestGeminiNarrationWaitsForTheFirstResultAudioAfterAToolAnswer(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, explainStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`) // the tool-only turn
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Status note."}`)
	read(t, conn, ctx)
	send(t, conn, ctx, answer("c1"))
	g.waitFor(2)
	time.Sleep(60 * time.Millisecond)
	if g.count() != 2 {
		t.Fatal("narration was sent in the gap before the tool result was spoken")
	}
	g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 480) + `"}}]}}}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	g.waitFor(3)
}

func TestGeminiExplainAnswerIsSilentAndDoesNotBlockNarration(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, explainStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"e1","name":"explain","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Line one."}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"e1","output":"{\"ok\":true,\"steps\":2}"}}`)
	got := g.waitFor(3)
	resp := got[1]["toolResponse"].(map[string]any)["functionResponses"].([]any)[0].(map[string]any)
	if resp["scheduling"] != "SILENT" || got[2]["clientContent"] == nil {
		t.Fatalf("explain must be silent and let lesson lines speak: %v", got[1:])
	}
}

func TestGeminiNarrationIsNotStuckWhenTheToolResultNeverSpeaks(t *testing.T) {
	old := awaitResultTimeout
	awaitResultTimeout = 80 * time.Millisecond
	t.Cleanup(func() { awaitResultTimeout = old })
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, explainStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Status note."}`)
	read(t, conn, ctx)
	send(t, conn, ctx, answer("c1"))
	g.waitFor(3)
}

func TestGeminiRetainedAnswersCountTowardCallLimit(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"open_tab": true})
	var calls []rawCall
	for i := 0; i < maxOpenCalls; i++ {
		calls = append(calls, rawCall{ID: strconv.Itoa(i), Name: "open_tab"})
	}
	tools.accept(calls, marshal)
	for i := 0; i < maxOpenCalls-1; i++ {
		tools.answer(strconv.Itoa(i), "ok")
	}
	events, refused := tools.accept([]rawCall{{ID: "extra", Name: "open_tab"}}, marshal)
	if len(events) != 0 || len(refused) != 1 {
		t.Fatal("held answers must retain their admission slots until sent or cancelled")
	}
}

func TestGeminiNarrationWaitsWhenToolTurnCompletesAfterItsAnswer(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, explainStartFrame)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Status note."}`)
	read(t, conn, ctx)
	send(t, conn, ctx, answer("c1"))
	g.waitFor(2)
	// The original tool-call turn can finish after the application has already answered it.
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	time.Sleep(30 * time.Millisecond)
	if g.count() != 2 {
		t.Fatal("late completion of the tool-call turn interrupted the pending spoken result")
	}
	g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 480) + `"}}]}}}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	g.waitFor(3)
}
