package voicelive

import (
	"strings"
	"testing"
)

func statusFrame(id, text string) string {
	return `{"type":"session.status.append","event_id":"` + id + `","content":"` + text + `"}`
}

func promptText(g *fakeGemini, index int) string {
	frame := g.waitFor(index + 1)[index]["clientContent"].(map[string]any)
	return frame["turns"].([]any)[0].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"].(string)
}

// A progress note is said in the model's own words, so it carries the status instruction, not the
// word-for-word one a result carries.
func TestStatusIsSaidInTheModelsOwnWords(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, statusFrame("s1", "Reading the CI logs."))
	if f := read(t, conn, ctx); f["type"] != "session.status.appended" || f["client_event_id"] != "s1" {
		t.Fatalf("ack = %v", f)
	}
	text := promptText(g, 1)
	if !strings.HasPrefix(text, statusPrefix) || !strings.HasSuffix(text, "Reading the CI logs.") || strings.Contains(text, "word for word") {
		t.Fatalf("prompt = %q", text)
	}
}

// Only the newest note is worth hearing: older ones that were not said yet are replaced, never queued.
func TestStatusKeepsOnlyTheNewestNoteWhileTheVoiceIsBusy(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, statusFrame("s1", "First note."))
	send(t, conn, ctx, statusFrame("s2", "Second note."))
	read(t, conn, ctx)
	read(t, conn, ctx)
	settle()
	if g.count() != 1 {
		t.Fatal("a status was sent during a generation")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	text := promptText(g, 1)
	if strings.Contains(text, "First note.") || !strings.Contains(text, "Second note.") {
		t.Fatalf("prompt = %q", text)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx) // usage
	read(t, conn, ctx) // usage
	settle()
	if g.count() != 2 {
		t.Fatal("a status was said twice")
	}
}

// A result is the news: it goes first and a note that was waiting behind it is dropped.
func TestAResultSupersedesAWaitingStatus(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, statusFrame("s1", "Still reading."))
	send(t, conn, ctx, commentaryFrame(0, "The test passed."))
	read(t, conn, ctx)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	text := promptText(g, 1)
	if !strings.HasPrefix(text, narrationPrefix) || strings.Contains(text, "Still reading.") {
		t.Fatalf("prompt = %q", text)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	read(t, conn, ctx)
	settle()
	if g.count() != 2 {
		t.Fatal("the superseded status was said after the result")
	}
}

// A result already waiting means a note would only delay it.
func TestStatusIsIgnoredWhileAResultWaits(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, commentaryFrame(0, "The test passed."))
	send(t, conn, ctx, statusFrame("s1", "Still reading."))
	read(t, conn, ctx)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	if text := promptText(g, 1); strings.Contains(text, "Still reading.") {
		t.Fatalf("prompt = %q", text)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	read(t, conn, ctx)
	settle()
	if g.count() != 2 {
		t.Fatal("a status was said after the result")
	}
}

// A note said after the person interrupts would answer a question they did not ask.
func TestAnInterruptionDropsAWaitingStatus(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, statusFrame("s1", "Stale note."))
	read(t, conn, ctx)
	g.push(`{"serverContent":{"interrupted":true}}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	if g.count() != 1 {
		t.Fatal("a stale status was said after an interruption")
	}
}

func TestStatusIsDroppedWhenThePersonSpeaksAndIgnoredWhileTheyHaveTheFloor(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, statusFrame("s1", "Stale note."))
	read(t, conn, ctx)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, statusFrame("s2", "Note into speech."))
	read(t, conn, ctx)
	send(t, conn, ctx, speechStopped)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	if g.count() != 1 {
		t.Fatal("a status was said after the person spoke")
	}
}

// A status prompt must explicitly forbid tool calls so a progress note cannot re-trigger actions.
func TestStatusPromptForbidsFunctionCalls(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, statusFrame("s1", "Checking the build."))
	read(t, conn, ctx)
	text := promptText(g, 1)
	if !strings.Contains(strings.ToLower(text), "do not call any functions") {
		t.Fatalf("status prompt missing function-call prohibition: %q", text)
	}
}

// A progress note is bounded to 1 KiB and refused visibly with append_too_long when larger.
func TestOversizedStatusIsRefusedVisibly(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, statusFrame("s_big", strings.Repeat("x", 1025)))
	f := read(t, conn, ctx)
	e, _ := f["error"].(map[string]any)
	if f["type"] != "error" || e["code"] != "append_too_long" || e["client_event_id"] != "s_big" {
		t.Fatalf("oversized status not refused with append_too_long: %v", f)
	}
	settle()
	if g.count() != 1 {
		t.Fatalf("oversized status reached upstream: %d frames", g.count())
	}
	send(t, conn, ctx, statusFrame("s_ok", strings.Repeat("x", 1024)))
	if ack := read(t, conn, ctx); ack["type"] != "session.status.appended" || ack["client_event_id"] != "s_ok" {
		t.Fatalf("1 KiB status refused: %v", ack)
	}
	g.waitFor(2)
}

// A progress note held before an upstream reconnect is stale and must not be spoken after resumption.
func TestResumeDropsWaitingStatusNote(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(audioFrame())
	read(t, conn, ctx)
	send(t, conn, ctx, statusFrame("s1", "Pre-reconnect note."))
	read(t, conn, ctx)
	g.dropLatest()
	waitConnections(t, g, 2)
	g.waitFor(2)
	g.push(`{"setupComplete":{}}`)
	settle()
	if g.count() != 2 {
		t.Fatalf("stale status note was spoken after resume: %v", g.waitFor(3)[2])
	}
}
