package voicelive

import (
	"testing"
	"time"
)

const userWords = `{"serverContent":{"inputTranscription":{"text":"what is the status"}}}`

func audioFrame() string {
	return `{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 480) + `"}}]}}}`
}

func shortUserTurn(t *testing.T, d time.Duration) {
	old := userTurnTimeout
	userTurnTimeout = d
	t.Cleanup(func() { userTurnTimeout = old })
}

// Narration sent between the end of the person's speech and the model's first output would cancel
// the answer that is about to start (turn_complete interrupts generation), so it must wait.
func TestNarrationWaitsForTheAnswerToARecognisedUserTurn(t *testing.T) {
	shortUserTurn(t, 10*time.Second)
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(userWords)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Task finished."}`)
	read(t, conn, ctx)
	time.Sleep(50 * time.Millisecond)
	if g.count() != 1 {
		t.Fatal("narration was sent while the user's answer was still due")
	}
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	g.waitFor(2) // the answer completed: queued narration is released
}

func TestNarrationWaitsAfterPushToTalkRelease(t *testing.T) {
	shortUserTurn(t, 10*time.Second)
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	send(t, conn, ctx, `{"type":"session.input_audio.append","audio":"`+pcm(1, 480)+`"}`)
	send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
	g.waitFor(3) // audio, audioStreamEnd
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Task finished."}`)
	read(t, conn, ctx)
	time.Sleep(50 * time.Millisecond)
	if g.count() != 3 {
		t.Fatal("narration was sent after the key was released but before any answer")
	}
	g.push(audioFrame())
	g.push(`{"serverContent":{"turnComplete":true}}`)
	g.waitFor(4)
}

func TestAnUnansweredUserTurnReleasesNarrationWithinTheBound(t *testing.T) {
	shortUserTurn(t, 80*time.Millisecond)
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(userWords)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Task finished."}`)
	read(t, conn, ctx)
	g.waitFor(2)
}

func TestInterruptionRetiresOwnershipAndAReplacementTurnTakesItAgain(t *testing.T) {
	shortUserTurn(t, 10*time.Second)
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(userWords)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"interrupted":true}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Later."}`)
	read(t, conn, ctx)
	// Interruption retired the stale ownership; nothing is pending, so narration is not held.
	g.waitFor(2)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	// A replacement turn owns the floor again.
	g.push(userWords)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n2","content":"Again."}`)
	read(t, conn, ctx)
	time.Sleep(50 * time.Millisecond)
	if g.count() != 2 {
		t.Fatal("a replacement turn did not take ownership")
	}
}

// The model answering with a tool call is an answer: a silent start_task must not deadlock narration.
func TestToolCallReleasesOwnershipSoNarrationFollowsASilentStartTask(t *testing.T) {
	shortUserTurn(t, 10*time.Second)
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(userWords)
	read(t, conn, ctx)
	g.push(`{"toolCall":{"functionCalls":[{"id":"s1","name":"start_task","args":{}}]}}`)
	for i := 0; i < 4; i++ {
		read(t, conn, ctx)
	}
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Line one."}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"s1","output":"{\"ok\":true,\"status\":\"started\"}"}}`)
	got := g.waitFor(3)
	if got[2]["clientContent"] == nil {
		t.Fatalf("narration line did not follow the silent start_task: %v", got[2])
	}
}

func TestLateTranscriptOfAnAlreadyAnsweredTurnDoesNotOwnTheFloor(t *testing.T) {
	shortUserTurn(t, 10*time.Second)
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, startTaskStartFrame)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(userWords) // the tail of the words arrives after the answer began
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"n1","content":"Later."}`)
	read(t, conn, ctx)
	g.waitFor(2)
}
