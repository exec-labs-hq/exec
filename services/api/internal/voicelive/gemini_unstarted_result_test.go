package voicelive

import (
	"fmt"
	"strings"
	"testing"
)

// A successful upstream write is not speech: an interruption before the first output can cancel
// the generation entirely. Keep that result ahead of later updates until it actually starts.
func TestUnstartedResultIsRetriedBeforeLaterResultsAfterInterruption(t *testing.T) {
	for _, transcriptFirst := range []bool{false, true} {
		t.Run(fmt.Sprintf("transcript_first=%t", transcriptFirst), func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
			send(t, conn, ctx, resultFrame(0, "First result."))
			read(t, conn, ctx)
			assertResultPrompt(t, g, 1, "First result.")
			send(t, conn, ctx, resultFrame(1, "Second result."))
			read(t, conn, ctx)
			if transcriptFirst {
				// Transcription is generated text, not evidence that the sound began.
				g.push(`{"serverContent":{"outputTranscription":{"text":"First result."}}}`)
				read(t, conn, ctx)
			}
			g.push(`{"serverContent":{"interrupted":true}}`)
			read(t, conn, ctx)
			g.push(`{"serverContent":{"turnComplete":true}}`)
			read(t, conn, ctx)
			assertResultPrompt(t, g, 2, "First result.")
			g.push(audioFrame())
			read(t, conn, ctx)
			g.push(`{"serverContent":{"turnComplete":true}}`)
			read(t, conn, ctx)
			assertResultPrompt(t, g, 3, "Second result.")
			g.push(audioFrame())
			read(t, conn, ctx)
			g.push(`{"serverContent":{"turnComplete":true}}`)
			read(t, conn, ctx)
			settle()
			if g.count() != 4 {
				t.Fatalf("unexpected replay after both results started: %d upstream frames", g.count())
			}
		})
	}
}

// Once the voice has begun, talking over it is intentional. Replaying that result would repeat its
// opening words, so only the not-yet-started result should remain after the interruption.
func TestStartedResultIsNotRetriedAfterInterruption(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, resultFrame(0, "First result."))
	read(t, conn, ctx)
	assertResultPrompt(t, g, 1, "First result.")
	send(t, conn, ctx, resultFrame(1, "Second result."))
	read(t, conn, ctx)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"interrupted":true}}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	assertResultPrompt(t, g, 2, "Second result.")
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	if g.count() != 3 {
		t.Fatalf("a result already begun was repeated: %d upstream frames", g.count())
	}
}

// Restoring a dispatched result must not evict any accepted result when the bounded waiting queue
// is full, and an update visibly refused for lack of space must never appear in the recovery.
func TestUnstartedResultRecoveryPreservesAFullWaitingQueue(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, resultFrame(0, "Result 0."))
	read(t, conn, ctx)
	assertResultPrompt(t, g, 1, "Result 0.")
	for i := 1; i <= maxQueued; i++ {
		send(t, conn, ctx, resultFrame(i, fmt.Sprintf("Result %d.", i)))
		if f := read(t, conn, ctx); f["type"] != "session.commentary.appended" {
			t.Fatalf("waiting result %d was not accepted: %v", i, f)
		}
	}
	send(t, conn, ctx, resultFrame(maxQueued+1, "Refused result."))
	f := read(t, conn, ctx)
	e, _ := f["error"].(map[string]any)
	if f["type"] != "error" || e["code"] != "commentary_queue_full" {
		t.Fatalf("full queue did not refuse overflow visibly: %v", f)
	}
	g.push(`{"serverContent":{"interrupted":true}}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	for i := 0; i <= maxQueued; i++ {
		assertResultPrompt(t, g, 2+i, fmt.Sprintf("Result %d.", i))
		g.push(audioFrame())
		read(t, conn, ctx)
		g.push(`{"serverContent":{"turnComplete":true}}`)
		read(t, conn, ctx)
	}
	settle()
	if g.count() != 3+maxQueued {
		t.Fatalf("accepted result lost, replayed, or refused result spoken: %d upstream frames", g.count())
	}
}

func assertResultPrompt(t *testing.T, g *fakeGemini, index int, want string) {
	t.Helper()
	if text := narrationText(t, g.waitFor(index + 1)[index]); !strings.HasSuffix(text, want) {
		t.Fatalf("prompt %d = %q, want result %q", index, text, want)
	}
}
