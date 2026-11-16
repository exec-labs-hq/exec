package voicelive

import "testing"

// An old reply ending cannot answer the new question, even when the question's
// speech_stopped reaches the relay before Gemini reports the interruption.
func TestRetainedResultWaitsForTheReplacementQuestionsAnswer(t *testing.T) {
	for _, interrupted := range []bool{false, true} {
		name := "old_completion"
		if interrupted {
			name = "old_interruption_and_completion"
		}
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
			g.push(audioFrame())
			read(t, conn, ctx)
			send(t, conn, ctx, resultFrame(1, "The earlier task finished."))
			read(t, conn, ctx)
			send(t, conn, ctx, speechStarted)
			send(t, conn, ctx, speechStopped)
			send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"barrier","content":"x"}`)
			read(t, conn, ctx)
			// A late packet from the old answer is not an answer to the new question either.
			g.push(audioFrame())
			read(t, conn, ctx)
			if interrupted {
				g.push(`{"serverContent":{"interrupted":true}}`)
				read(t, conn, ctx)
			}
			g.push(`{"serverContent":{"turnComplete":true}}`)
			read(t, conn, ctx)
			settle()
			if narrationSent(g, 1) {
				t.Fatal("retained result displaced the replacement question before its answer began")
			}
			g.push(audioFrame())
			read(t, conn, ctx)
			g.push(`{"serverContent":{"turnComplete":true}}`)
			read(t, conn, ctx)
			g.waitFor(2)
		})
	}
}
