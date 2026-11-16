package voicelive

import "testing"

// Dispatching between interrupted and turnComplete lets the old completion consume the retry.
func TestResultRetryWaitsForTheInterruptedTurnsCompletion(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, resultFrame(0, "First result."))
	read(t, conn, ctx)
	assertResultPrompt(t, g, 1, "First result.")
	g.push(`{"serverContent":{"interrupted":true}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, resultFrame(1, "Second result."))
	read(t, conn, ctx)
	settle()
	if g.count() != 2 {
		t.Fatal("retry started before the interrupted turn completed")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	assertResultPrompt(t, g, 2, "First result.")
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	assertResultPrompt(t, g, 3, "Second result.")
}
