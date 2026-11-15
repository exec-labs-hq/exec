package voicelive

import (
	"fmt"
	"strings"
	"testing"
)

func commentaryFrame(i int, text string) string {
	return fmt.Sprintf(`{"type":"session.commentary.append","event_id":"n%d","content":%q}`, i, text)
}

func narrationText(t *testing.T, frame map[string]any) string {
	t.Helper()
	cc, ok := frame["clientContent"].(map[string]any)
	if !ok {
		t.Fatalf("not a narration turn: %v", frame)
	}
	return cc["turns"].([]any)[0].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"].(string)
}

// A full queue refuses the next line visibly instead of dropping one already accepted.
func TestCommentaryQueueRefusesVisiblyAndKeepsAcceptedLinesInOrder(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(audioFrame()) // the model is speaking, so nothing flushes yet
	read(t, conn, ctx)
	// A long result split by the desktop into 1200-character chunks: more than the queue holds.
	for i := 0; i < maxQueued+2; i++ {
		send(t, conn, ctx, commentaryFrame(i, fmt.Sprintf("chunk-%d ", i)+strings.Repeat("x", 1190)))
		f := read(t, conn, ctx)
		if i < maxQueued {
			if f["type"] != "session.commentary.appended" || f["client_event_id"] != fmt.Sprintf("n%d", i) {
				t.Fatalf("append %d not acknowledged: %v", i, f)
			}
			continue
		}
		e, _ := f["error"].(map[string]any)
		if f["type"] != "error" || e["code"] != "commentary_queue_full" || e["client_event_id"] != fmt.Sprintf("n%d", i) {
			t.Fatalf("append %d must be refused visibly: %v", i, f)
		}
	}
	for i := 0; i < maxQueued; i++ {
		g.push(`{"serverContent":{"turnComplete":true}}`)
		read(t, conn, ctx)
		got := g.waitFor(2 + i)
		if text := narrationText(t, got[1+i]); !strings.Contains(text, fmt.Sprintf("chunk-%d ", i)) {
			t.Fatalf("line %d spoken out of order or lost: %.60s", i, text)
		}
		if i+1 < maxQueued {
			g.push(audioFrame())
			read(t, conn, ctx)
		}
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	if g.count() != 1+maxQueued {
		t.Fatalf("refused lines were spoken: %d frames", g.count())
	}
}
