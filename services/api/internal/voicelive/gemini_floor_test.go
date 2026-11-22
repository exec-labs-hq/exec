package voicelive

import (
	"testing"
	"time"
)

const (
	speechStarted = `{"type":"session.input_audio.speech_started"}`
	speechStopped = `{"type":"session.input_audio.speech_stopped"}`
)

func narrationSent(g *fakeGemini, since int) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, f := range g.frames[since:] {
		if f["clientContent"] != nil {
			return true
		}
	}
	return false
}

func settle() { time.Sleep(50 * time.Millisecond) }

// In hands-free mode the microphone streams continuously, so only the client's voice detector can
// say the person is speaking before the provider has transcribed a word.
func TestDetectedSpeechOwnsTheFloorBeforeAnyTranscript(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, appendAudio(pcm(16, 4800)))
	g.waitFor(2)
	send(t, conn, ctx, commentaryFrame(0, "An earlier task finished."))
	read(t, conn, ctx)
	settle()
	if narrationSent(g, 2) {
		t.Fatal("narration was sent into speech the client's detector reported")
	}
	// Speech ends and the answer is due: still held until the model answers, then spoken.
	send(t, conn, ctx, speechStopped)
	settle()
	if narrationSent(g, 2) {
		t.Fatal("narration was sent while the answer to the person was due")
	}
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	g.waitFor(3)
	if !narrationSent(g, 2) {
		t.Fatal("narration was never spoken after the person's turn was answered")
	}
}

// Narration already queued when the person starts talking must not be sent in the gap between the
// model finishing its reply and the person's words being transcribed.
func TestQueuedNarrationYieldsToSpeechThatStartsAfterItWasQueued(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(audioFrame())
	read(t, conn, ctx)
	send(t, conn, ctx, commentaryFrame(0, "A result."))
	read(t, conn, ctx)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"barrier","content":"x"}`)
	read(t, conn, ctx) // the relay has processed the speech start
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	if narrationSent(g, 1) {
		t.Fatal("narration cut in as the model finished while the person had begun to speak")
	}
}

// The model may begin to answer while the person is still talking (an overlap). That does not
// give narration the floor: the person's speech is still in progress.
func TestAModelReplyDoesNotEndTheFloorWhileSpeechContinues(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, commentaryFrame(0, "A result."))
	read(t, conn, ctx)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	if narrationSent(g, 1) {
		t.Fatal("narration was sent while speech was still in progress")
	}
}

// A client that never reports the end of speech cannot hold narration back for good.
func TestUnendedSpeechReleasesNarrationAtTheBound(t *testing.T) {
	defer func(old time.Duration) { userSpeechBound = old }(userSpeechBound)
	userSpeechBound = 200 * time.Millisecond
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, commentaryFrame(0, "A result."))
	read(t, conn, ctx)
	time.Sleep(30 * time.Millisecond)
	if narrationSent(g, 1) {
		t.Fatal("narration was sent before the bound")
	}
	g.waitFor(2)
	if !narrationSent(g, 1) {
		t.Fatal("narration stayed held past the bound on a speech start that never ended")
	}
}

// Speech reported while the input is muted cannot be real speech, so it holds nothing.
func TestSpeechReportedWhileMutedHoldsNothing(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
	g.waitFor(2) // the end of input reached the provider
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, commentaryFrame(0, "A result."))
	read(t, conn, ctx)
	g.waitFor(3)
	if !narrationSent(g, 2) {
		t.Fatal("muted speech claim held narration")
	}
}

// A planned rotation never abandons speech that is still being captured.
func TestGoAwayWaitsWhileSpeechIsInProgress(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	g.push(resumableHandle)
	send(t, conn, ctx, speechStarted)
	settle()
	g.push(`{"goAway":{"timeLeft":"10s"}}`)
	settle()
	if g.connections() != 1 {
		t.Fatal("rotated while the person was speaking")
	}
	send(t, conn, ctx, speechStopped)
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"stop_barrier","content":"x"}`)
	read(t, conn, ctx)
	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	waitConnections(t, g, 2)
}

// A second push-to-talk press arrives as unmute, then speech_started. Narration already queued while
// the model was answering must stay held until the new turn is answered, before any transcript.
func TestRepeatedPushToTalkHoldsQueuedNarrationBeforeTheTranscript(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	// First press and release, then the model starts a reply.
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, appendAudio(pcm(16, 4800)))
	send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
	g.push(audioFrame())
	read(t, conn, ctx)
	send(t, conn, ctx, commentaryFrame(0, "A result."))
	read(t, conn, ctx) // queued behind the reply
	// Second press, in the order the client sends it.
	send(t, conn, ctx, `{"type":"session.input_audio.unmute"}`)
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"barrier","content":"x"}`)
	read(t, conn, ctx) // the relay has processed both
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	settle()
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, f := range g.frames {
		if f["clientContent"] != nil {
			t.Fatal("queued narration flushed into the second press before its words were transcribed")
		}
	}
}
