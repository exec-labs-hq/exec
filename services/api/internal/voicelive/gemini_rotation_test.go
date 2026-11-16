package voicelive

import (
	"testing"
	"time"
)

func waitConnections(t *testing.T, g *fakeGemini, n int) {
	t.Helper()
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(2 * time.Millisecond) {
		if g.connections() >= n {
			return
		}
	}
	t.Fatalf("upstream connections = %d, want %d", g.connections(), n)
}

const resumableHandle = `{"sessionResumptionUpdate":{"newHandle":"h1","resumable":true}}`

// While the model is mid-reply the old connection keeps working: the rotation waits for the turn.
func TestGoAwayWaitsForTheActiveReplyToFinish(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"10s"}}`)
	g.push(audioFrame()) // still read from the old connection, in order
	if f := read(t, conn, ctx); f["type"] != "session.output_audio.delta" {
		t.Fatalf("frame = %v", f)
	}
	if g.connections() != 1 {
		t.Fatal("rotated in the middle of a reply")
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	waitConnections(t, g, 2)
	if h := g.waitFor(2)[1]["setup"].(map[string]any)["sessionResumption"].(map[string]any)["handle"]; h != "h1" {
		t.Fatalf("handle = %v", h)
	}
}

// An open tool call also holds the rotation; once it is answered and spoken nothing is retired.
func TestGoAwayWaitsForPendingToolsAndThenRetiresNothing(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	g.push(`{"goAway":{"timeLeft":"10s"}}`)
	send(t, conn, ctx, answer("c1"))
	g.waitFor(2) // the tool response reached the provider
	if g.connections() != 1 {
		t.Fatal("rotated while a result still had to be spoken")
	}
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	waitConnections(t, g, 2)
	g.push(`{"setupComplete":{}}`)
	time.Sleep(40 * time.Millisecond)
	if g.count() != 3 {
		t.Fatalf("a completed call was answered or replayed after rotation: %v", g.waitFor(3)[2])
	}
}

func TestGoAwayWithoutAHandleKeepsServingThenEndsAtTheDeadline(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(`{"goAway":{"timeLeft":"1.3s"}}`)
	g.push(audioFrame())
	if f := read(t, conn, ctx); f["type"] != "session.output_audio.delta" {
		t.Fatalf("the session ended at the warning instead of the deadline: %v", f)
	}
	start := time.Now()
	closed := read(t, conn, ctx)
	if closed["type"] != "session.closed" || closed["reason"] != "session_expired" {
		t.Fatalf("closed = %v", closed)
	}
	if time.Since(start) < 150*time.Millisecond {
		t.Fatalf("ended before the deadline: %v", time.Since(start))
	}
	if g.connections() != 1 {
		t.Fatal("reconnected without a handle")
	}
}

// With a handle but no safe boundary, the deadline bounds the wait.
func TestGoAwayDeadlineRotatesEvenWhileTheModelIsStillSpeaking(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"1.3s"}}`)
	g.push(audioFrame())
	read(t, conn, ctx)
	if g.connections() != 1 {
		t.Fatal("rotated before the deadline")
	}
	waitConnections(t, g, 2)
}

// A call still open at the deadline is answered "unknown outcome", never replayed, and a result the
// desktop had already produced is delivered as it was.
func TestRetiredCallsAreAnsweredTruthfullyWithoutReplay(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(`{"toolCall":{"functionCalls":[{"id":"c1","name":"open_tab","args":{}},{"id":"c2","name":"open_tab","args":{}}]}}`)
	for i := 0; i < 7; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"c1","output":"tab opened"}}`)
	send(t, conn, ctx, `{"type":"session.thinking.append","content":"x"}`) // ordering barrier
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"1.2s"}}`)
	if f := read(t, conn, ctx); f["type"] != "session.tool_call.cancelled" {
		t.Fatalf("frame = %v", f)
	}
	g.waitFor(2)
	g.push(`{"setupComplete":{}}`)
	answers := g.waitFor(3)[2]["toolResponse"].(map[string]any)["functionResponses"].([]any)
	byID := map[string]string{}
	for _, a := range answers {
		m := a.(map[string]any)
		out, _ := m["response"].(map[string]any)["output"].(string)
		if out == "" {
			out = marshalString(m["response"].(map[string]any)["output"])
		}
		byID[m["id"].(string)] = out
	}
	if byID["c1"] != "tab opened" {
		t.Fatalf("a result already produced must be delivered as it was: %v", byID)
	}
	if !contains(byID["c2"], "unknown") || contains(byID["c2"], "cancelled") || contains(byID["c2"], "undone") {
		t.Fatalf("an unreported call must be answered as unknown, got %q", byID["c2"])
	}
	g.push(`{"toolCall":{"functionCalls":[{"id":"c2","name":"open_tab","args":{}}]}}`)
	time.Sleep(30 * time.Millisecond)
	if g.count() != 3 {
		t.Fatal("a retired call was replayed")
	}
}

func contains(s, sub string) bool { return len(sub) > 0 && len(s) >= len(sub) && indexOf(s, sub) >= 0 }

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}

// Before any resume, provider offsets are exact. Afterwards the relay cannot know whether they
// restarted, so it falls back to the PCM clock and says so.
func TestTranscriptOffsetsAreNotClaimedExactAfterAResume(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(`{"serverContent":{"inputTranscription":{"text":"a","startOffset":"0.5s","endOffset":"1s"}}}`)
	if f := read(t, conn, ctx); f["offset_source"] != "provider" || f["end_ms"] != float64(1000) {
		t.Fatalf("before resume = %v", f)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`) // answered: nothing is owed
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"10s"}}`) // idle and resumable: rotates at once
	waitConnections(t, g, 2)
	g.push(`{"setupComplete":{}}`)
	g.push(`{"serverContent":{"inputTranscription":{"text":"b","startOffset":"0.2s","endOffset":"0.6s"}}}`)
	f := read(t, conn, ctx)
	if f["offset_source"] != "pcm_clock" || f["start_ms"].(float64) < 500 || f["end_ms"].(float64) < 1000 || f["end_ms"].(float64) < f["start_ms"].(float64) {
		t.Fatalf("after resume = %v", f)
	}
}

// A recognised user turn that has not been answered yet is not a safe boundary: the old connection
// still owes the person a reply. Rotation follows the reply, or the deadline.
func TestGoAwayWaitsForTheAnswerToARecognisedUserTurn(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(userWords)
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"10s"}}`)
	time.Sleep(40 * time.Millisecond)
	if g.connections() != 1 {
		t.Fatal("rotated while a recognised user turn still awaited its first reply")
	}
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	waitConnections(t, g, 2)
}

func TestGoAwayDeadlineRotatesEvenIfTheUserTurnWasNeverAnswered(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	g.push(userWords)
	read(t, conn, ctx)
	g.push(`{"goAway":{"timeLeft":"1.3s"}}`)
	waitConnections(t, g, 2)
}

// When a resumable planned rotation is waiting on an active reply, turnComplete must rotate first
// instead of starting a new clientContent turn on the dying socket.
func TestGoAwayRotatesBeforeFlushingQueuedNarrationOrStatus(t *testing.T) {
	t.Run("commentary", func(t *testing.T) {
		g := newGemini(t)
		conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
		g.push(resumableHandle)
		g.push(audioFrame())
		read(t, conn, ctx)
		g.push(`{"goAway":{"timeLeft":"5s"}}`)
		send(t, conn, ctx, commentaryFrame(0, "The test passed."))
		read(t, conn, ctx)
		g.push(`{"serverContent":{"turnComplete":true}}`)
		read(t, conn, ctx)
		if got := g.waitFor(2); got[1]["setup"] == nil {
			t.Fatalf("started a new turn on the dying socket instead of rotating: %v", got[1])
		}
		waitConnections(t, g, 2)
		g.push(`{"setupComplete":{}}`)
		if text := narrationText(t, g.waitFor(3)[2]); !contains(text, "The test passed.") {
			t.Fatalf("queued commentary did not flush after resumption: %q", text)
		}
	})
	t.Run("status", func(t *testing.T) {
		g := newGemini(t)
		conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
		g.push(resumableHandle)
		g.push(audioFrame())
		read(t, conn, ctx)
		g.push(`{"goAway":{"timeLeft":"5s"}}`)
		send(t, conn, ctx, statusFrame("s1", "Reading logs."))
		read(t, conn, ctx)
		g.push(`{"serverContent":{"turnComplete":true}}`)
		read(t, conn, ctx)
		if got := g.waitFor(2); got[1]["setup"] == nil {
			t.Fatalf("started a new turn on the dying socket instead of rotating: %v", got[1])
		}
		waitConnections(t, g, 2)
		g.push(`{"setupComplete":{}}`)
		settle()
		if g.count() != 2 {
			t.Fatalf("dropped status note was spoken after rotation: %v", g.waitFor(3)[2])
		}
	})
}
