package voicelive

import (
	"context"
	"encoding/base64"
	"strconv"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func pcm(fill byte, n int) string {
	buf := make([]byte, n)
	for i := range buf {
		buf[i] = fill
	}
	return base64.StdEncoding.EncodeToString(buf)
}

func appendAudio(data string) string {
	return `{"type":"session.input_audio.append","audio":"` + data + `"}`
}

// openUnready starts a session and returns before setupComplete.
func openUnready(t *testing.T, g *fakeGemini) (*websocket.Conn, context.Context) {
	t.Helper()
	conn, ctx := dial(t, relayFor(t, &fakeUpstream{server: g.server}, func(c *Config) {
		c.Provider = ProviderGemini
		c.APIKey = "gm-server-secret"
	}))
	send(t, conn, ctx, geminiStartFrame)
	g.waitFor(1)
	return conn, ctx
}

func audioData(frame map[string]any) string {
	rt, _ := frame["realtimeInput"].(map[string]any)
	a, _ := rt["audio"].(map[string]any)
	d, _ := a["data"].(string)
	return d
}

func wantError(t *testing.T, conn *websocket.Conn, ctx context.Context, code string) {
	t.Helper()
	f := read(t, conn, ctx)
	if f["type"] != "error" || f["error"].(map[string]any)["code"] != code {
		t.Fatalf("want error %q, got %v", code, f)
	}
	if c := read(t, conn, ctx); c["type"] != "session.closed" {
		t.Fatalf("want session.closed after the error, got %v", c)
	}
}

func TestGeminiAudioBeforeSetupCompleteIsQueuedAndFlushedInOrder(t *testing.T) {
	g := newGemini(t)
	conn, ctx := openUnready(t, g)
	send(t, conn, ctx, appendAudio(pcm(1, 4800)))
	send(t, conn, ctx, appendAudio(pcm(2, 4800)))
	time.Sleep(50 * time.Millisecond)
	g.push(`{"setupComplete":{}}`)
	got := g.waitFor(3)
	if audioData(got[1]) != pcm(1, 4800) || audioData(got[2]) != pcm(2, 4800) {
		t.Fatalf("early audio lost or reordered: %v", got[1:])
	}
	read(t, conn, ctx) // session.started
	send(t, conn, ctx, `{"type":"session.close"}`)
	closed := read(t, conn, ctx)
	if closed["usage"].(map[string]any)["seconds"] != 0.2 {
		t.Fatalf("server input clock must match the audio the client sent: %v", closed)
	}
}

func TestGeminiAudioDuringResumeIsQueuedOnceAndNotReplayed(t *testing.T) {
	g := newGemini(t)
	conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
	send(t, conn, ctx, appendAudio(pcm(1, 4800)))
	g.waitFor(2)
	g.push(`{"sessionResumptionUpdate":{"newHandle":"h1","resumable":true}}`)
	g.push(`{"goAway":{"timeLeft":"5s"}}`)
	deadline := time.Now().Add(3 * time.Second)
	for g.connections() < 2 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	g.waitFor(3)
	send(t, conn, ctx, appendAudio(pcm(2, 4800)))
	time.Sleep(50 * time.Millisecond)
	g.push(`{"setupComplete":{}}`)
	got := g.waitFor(4)
	time.Sleep(50 * time.Millisecond)
	if len(g.waitFor(4)) != 4 || audioData(got[3]) != pcm(2, 4800) {
		t.Fatalf("audio during resume lost or earlier audio replayed: %v", got[2:])
	}
}

func TestGeminiPendingAudioOverflowFailsVisibly(t *testing.T) {
	g := newGemini(t)
	conn, ctx := openUnready(t, g)
	for i := 0; i < 8; i++ {
		send(t, conn, ctx, appendAudio(pcm(1, 150000)))
	}
	wantError(t, conn, ctx, "audio_overflow")
}

func TestGeminiOddOrInvalidInputPCMFailsVisibly(t *testing.T) {
	for name, data := range map[string]string{"odd": pcm(1, 3), "not base64": "!!!!"} {
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
			send(t, conn, ctx, appendAudio(data))
			wantError(t, conn, ctx, "invalid_audio")
			if g.count() != 1 {
				t.Fatal("bad PCM reached upstream")
			}
		})
	}
}

// brokenSession has an upstream whose connection is already closed, so every write fails.
func brokenSession(t *testing.T, g *fakeGemini) *geminiSession {
	t.Helper()
	ctx := context.Background()
	conn, _, err := websocket.Dial(ctx, g.server.URL, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.CloseNow()
	return &geminiSession{up: conn, ready: true, tools: newGeminiTools(map[string]bool{"open_tab": true}),
		fatalCh: make(chan string, 1)}
}

func TestGeminiUpstreamWriteFailureEndsTheSessionAndKeepsWorkQueued(t *testing.T) {
	ctx := context.Background()
	wantFatal := func(t *testing.T, s *geminiSession) {
		t.Helper()
		select {
		case <-s.fatalCh:
		default:
			t.Fatal("a failed upstream write did not end the session")
		}
	}
	t.Run("audio", func(t *testing.T) {
		s := brokenSession(t, newGemini(t))
		s.handleClient(ctx, clientFrame{Type: "session.input_audio.append", Audio: pcm(1, 4800)})
		wantFatal(t, s)
		if s.inputBytes != 0 {
			t.Fatalf("failed audio counted as accepted: %d", s.inputBytes)
		}
	})
	t.Run("tool answer", func(t *testing.T) {
		s := brokenSession(t, newGemini(t))
		s.tools.accept([]rawCall{{ID: "c1", Name: "open_tab"}}, marshal)
		s.handleClient(ctx, clientFrame{Type: "response.item.create", Item: struct {
			CallID string `json:"call_id"`
			Output string `json:"output"`
		}{CallID: "c1", Output: "ok"}})
		wantFatal(t, s)
	})
	t.Run("narration", func(t *testing.T) {
		s := brokenSession(t, newGemini(t))
		s.handleClient(ctx, clientFrame{Type: "session.commentary.append", Content: "hello"})
		wantFatal(t, s)
		if len(s.queue) != 1 {
			t.Fatalf("narration dropped on a failed write: %v", s.queue)
		}
	})
}

func TestGeminiOpenCallIDCannotBeOverwrittenAfterSeenWindowEviction(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"open_tab": true})
	tools.accept([]rawCall{{ID: "c1", Name: "open_tab"}}, marshal)
	first := tools.calls["c1"]
	for i := 0; i < maxSeenCalls+10; i++ {
		tools.accept([]rawCall{{ID: "x" + strconv.Itoa(i), Name: "nope"}}, marshal)
	}
	events, _ := tools.accept([]rawCall{{ID: "c1", Name: "open_tab"}}, marshal)
	if len(events) != 0 || tools.calls["c1"] != first {
		t.Fatalf("an open call was overwritten by a repeated id (events=%d)", len(events))
	}
}

func TestGeminiToolCallsWithMissingOrOversizedIDsFailVisibly(t *testing.T) {
	for name, id := range map[string]string{"missing": "", "oversized": string(make([]byte, 0)) + pcm(1, 200)} {
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
			g.push(`{"toolCall":{"functionCalls":[{"id":"` + id + `","name":"open_tab","args":{}}]}}`)
			wantError(t, conn, ctx, "invalid_tool_call")
		})
	}
}

func TestGeminiUnexpectedOutputAudioFailsVisibly(t *testing.T) {
	cases := map[string]string{
		"mime prefix":  `{"mimeType":"audio/pcmevil","data":"` + pcm(1, 480) + `"}`,
		"wrong rate":   `{"mimeType":"audio/pcm;rate=240000","data":"` + pcm(1, 480) + `"}`,
		"other type":   `{"mimeType":"audio/mp3","data":"` + pcm(1, 480) + `"}`,
		"not base64":   `{"mimeType":"audio/pcm;rate=24000","data":"@@@@"}`,
		"odd length":   `{"mimeType":"audio/pcm;rate=24000","data":"` + pcm(1, 3) + `"}`,
		"junk padding": `{"mimeType":"audio/pcm;rate=24000","data":"AAAA===="}`,
	}
	for name, part := range cases {
		t.Run(name, func(t *testing.T) {
			g := newGemini(t)
			conn, ctx := geminiSessionStarted(t, g, geminiStartFrame)
			g.push(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":` + part + `}]}}}`)
			wantError(t, conn, ctx, "invalid_audio_output")
		})
	}
}

func TestGeminiCancelledCallsHeldAnswerIsNeverSent(t *testing.T) {
	tools := newGeminiTools(map[string]bool{"open_tab": true})
	tools.accept([]rawCall{{ID: "c1", Name: "open_tab"}, {ID: "c2", Name: "open_tab"}}, marshal)
	if got := tools.answer("c1", "one"); got != nil {
		t.Fatalf("answer sent before its sibling: %v", got)
	}
	cancelled, _ := tools.cancel([]string{"c1"})
	if len(cancelled) != 1 {
		t.Fatalf("a held answer must still be cancellable: %v", cancelled)
	}
	got := tools.answer("c2", "two")
	if len(got) != 1 || got[0]["id"] != "c2" {
		t.Fatalf("cancelled call's answer leaked upstream: %v", got)
	}
	if len(tools.buffered) != 0 {
		t.Fatalf("buffered answers not cleaned up: %v", tools.buffered)
	}
}
