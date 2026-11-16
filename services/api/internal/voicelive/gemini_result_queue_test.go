package voicelive

import (
	"fmt"
	"strings"
	"testing"
)

func resultFrame(i int, text string) string {
	return fmt.Sprintf(`{"type":"session.commentary.append","event_id":"r%d","result":true,"content":%q}`, i, text)
}

// A worker's result is owed to the person. Speaking over the voice makes a lesson line stale, but
// the result they asked for is still said, once, when the voice is free again.
func TestResultsQueuedBeforeAnInterruptionAreStillSpoken(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"serverContent":{"outputTranscription":{"text":"talking"}}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, resultFrame(1, "Result one."))
	read(t, conn, ctx)
	send(t, conn, ctx, commentaryFrame(2, "A lesson line."))
	read(t, conn, ctx)
	send(t, conn, ctx, resultFrame(3, "Result two."))
	read(t, conn, ctx)
	g.push(`{"serverContent":{"interrupted":true}}`)
	if f := read(t, conn, ctx); f["type"] != "session.interrupted" {
		t.Fatalf("frame = %v", f)
	}
	for i, want := range []string{"Result one.", "Result two."} {
		g.push(`{"serverContent":{"turnComplete":true}}`)
		read(t, conn, ctx) // usage
		got := g.waitFor(2 + i)
		if text := narrationText(t, got[1+i]); !strings.HasSuffix(text, want) {
			t.Fatalf("spoken %d = %q, want the result %q and no lesson line", i, text, want)
		}
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	if g.count() != 3 {
		t.Fatalf("%d frames: the stale lesson line was spoken, or a result twice", g.count())
	}
}
