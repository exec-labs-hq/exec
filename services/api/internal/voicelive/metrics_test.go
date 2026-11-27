package voicelive

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/metrics"
)

const latencyCountMetric = "exec_api_voice_response_latency_seconds_count"

func exposition(t *testing.T, registry *metrics.Registry) string {
	t.Helper()
	recorder := httptest.NewRecorder()
	registry.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	return recorder.Body.String()
}

func expectMetric(t *testing.T, registry *metrics.Registry, line string) {
	t.Helper()
	text := exposition(t, registry)
	if !strings.Contains(text, line+"\n") {
		t.Fatalf("missing %q in:\n%s", line, text)
	}
}

func newRegistry() *metrics.Registry {
	return metrics.New(slog.New(slog.NewTextHandler(io.Discard, nil)))
}

// metricSession opens a relay wired to registry and returns a channel closed once Serve returns.
func metricSession(t *testing.T, g *fakeGemini, registry *metrics.Registry) (*websocket.Conn, context.Context, <-chan struct{}) {
	t.Helper()
	done := make(chan struct{})
	relay, err := New(Config{
		Provider: ProviderGemini, APIKey: "gm-server-secret", UpstreamURL: g.server.URL,
		Logger: slog.New(slog.NewTextHandler(io.Discard, nil)), Metrics: registry,
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		relay.Serve(w, r, "user_1")
	}))
	t.Cleanup(server.Close)
	conn, ctx := dial(t, server)
	return conn, ctx, done
}

func startMetricSession(t *testing.T, g *fakeGemini, registry *metrics.Registry, start string) (*websocket.Conn, context.Context, <-chan struct{}) {
	t.Helper()
	conn, ctx, done := metricSession(t, g, registry)
	send(t, conn, ctx, start)
	g.waitFor(1)
	g.push(`{"setupComplete":{}}`)
	if f := read(t, conn, ctx); f["type"] != "session.started" {
		t.Fatalf("frame = %v", f)
	}
	return conn, ctx, done
}

// syncClient waits until readClient has processed every preceding frame on conn.
func syncClient(t *testing.T, conn *websocket.Conn, ctx context.Context, id string) {
	t.Helper()
	send(t, conn, ctx, `{"type":"session.thinking.append","event_id":"`+id+`","content":"x"}`)
	if f := read(t, conn, ctx); f["type"] != "session.thinking.appended" {
		t.Fatalf("barrier frame = %v", f)
	}
}

func waitDone(t *testing.T, ctx context.Context, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("timed out waiting for session to finish")
	}
}

func TestEveryEndReasonAndRefusalMapsInsideTheCatalog(t *testing.T) {
	registry := newRegistry()
	relay := &Relay{cfg: Config{Metrics: registry}}
	reasons := []string{
		"client_closed", "idle", "session_limit", "session_expired", "go_away", "upstream_closed", "provider_error", "open_failed",
		"invalid_audio", "audio_overflow", "invalid_audio_output", "invalid_tool_call", "upstream_write_failed", "never_seen_before",
	}
	for _, reason := range reasons {
		relay.recordEnd(reason)
	}
	relay.recordRefusal("busy")
	relay.recordRefusal("unexpected_refusal")
	text := exposition(t, registry)
	if strings.Contains(text, "exec_metrics_rejected_total") {
		t.Fatalf("an end or refusal reason fell outside the catalog:\n%s", text)
	}
	for _, line := range []string{
		`exec_api_voice_sessions_total{end_reason="protocol_error"} 5`,
		`exec_api_voice_sessions_total{end_reason="busy"} 1`,
		`exec_api_voice_sessions_total{end_reason="other"} 2`,
	} {
		if !strings.Contains(text, line+"\n") {
			t.Errorf("missing %q in:\n%s", line, text)
		}
	}
}

func TestSessionCountsItsEndDurationAndReleasesTheActiveGauge(t *testing.T) {
	registry := newRegistry()
	g := newGemini(t)
	conn, ctx, done := startMetricSession(t, g, registry, geminiStartFrame)
	expectMetric(t, registry, `exec_api_voice_sessions_active 1`)
	send(t, conn, ctx, `{"type":"session.close"}`)
	if f := read(t, conn, ctx); f["type"] != "session.closed" {
		t.Fatalf("frame = %v", f)
	}
	_, _, _ = conn.Read(ctx)
	waitDone(t, ctx, done)
	expectMetric(t, registry, `exec_api_voice_sessions_total{end_reason="client_closed"} 1`)
	expectMetric(t, registry, `exec_api_voice_session_duration_seconds_count 1`)
	expectMetric(t, registry, `exec_api_voice_sessions_active 0`)
}

func TestARefusedStartIsCountedAsOpenFailedWithNoDuration(t *testing.T) {
	registry := newRegistry()
	g := newGemini(t)
	conn, ctx, done := metricSession(t, g, registry)
	send(t, conn, ctx, `{"type":"not.a.start"}`)
	waitDone(t, ctx, done)
	expectMetric(t, registry, `exec_api_voice_sessions_total{end_reason="open_failed"} 1`)
	if strings.Contains(exposition(t, registry), "exec_api_voice_session_duration_seconds_count") {
		t.Fatal("a session that never started must not have a duration")
	}
}

func TestBusyRefusalIsCounted(t *testing.T) {
	registry := newRegistry()
	relay, err := New(Config{APIKey: "k", MaxPerUser: 1, Metrics: registry, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))})
	if err != nil {
		t.Fatal(err)
	}
	release, err := relay.Acquire("user_1")
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	if _, err := relay.Acquire("user_1"); !errors.Is(err, ErrBusy) {
		t.Fatalf("err = %v, want ErrBusy", err)
	}
	expectMetric(t, registry, `exec_api_voice_sessions_total{end_reason="busy"} 1`)
}

func TestSilentToolCallFollowedByCommentaryDoesNotRecordAnswerLatency(t *testing.T) {
	registry := newRegistry()
	g := newGemini(t)
	conn, ctx, _ := startMetricSession(t, g, registry, startTaskStartFrame)

	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, speechStopped)
	syncClient(t, conn, ctx, "b1")

	g.push(`{"toolCall":{"functionCalls":[{"id":"s1","name":"start_task","args":{"request":"Check tests"}}]}}`)
	for range 4 {
		read(t, conn, ctx)
	}
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)

	send(t, conn, ctx, `{"type":"response.item.create","item":{"type":"function_call_output","call_id":"s1","output":"{\"ok\":true,\"status\":\"started\"}"}}`)
	g.waitFor(2) // setup + silent toolResponse

	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"c1","content":"Tests passed."}`)
	read(t, conn, ctx)
	g.waitFor(3) // commentary clientContent sent upstream

	g.push(audioFrame())
	read(t, conn, ctx)

	if strings.Contains(exposition(t, registry), latencyCountMetric) {
		t.Fatalf("silent tool call + later commentary must not record answer latency:\n%s", exposition(t, registry))
	}
}

func TestBargeInIgnoresTurnOneTailAudioAndTimesTurnTwoAnswer(t *testing.T) {
	registry := newRegistry()
	g := newGemini(t)
	conn, ctx, _ := startMetricSession(t, g, registry, geminiStartFrame)

	// Turn 1: user speaks and model starts answering.
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, speechStopped)
	syncClient(t, conn, ctx, "t1")
	g.push(audioFrame())
	read(t, conn, ctx)
	expectMetric(t, registry, latencyCountMetric+" 1")

	// Turn 2: user barges in and finishes speaking before Gemini sends interrupted for Turn 1.
	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, speechStopped)
	syncClient(t, conn, ctx, "t2")

	// Stale tail audio from Turn 1 arrives before interrupted: must NOT count as Turn 2's answer.
	g.push(audioFrame())
	read(t, conn, ctx)
	expectMetric(t, registry, latencyCountMetric+" 1")

	// Turn 1 ends via interrupted (+ turnComplete), then Turn 2's real audio answer arrives.
	g.push(`{"serverContent":{"interrupted":true}}`)
	read(t, conn, ctx)
	g.push(`{"serverContent":{"turnComplete":true}}`)
	read(t, conn, ctx)
	expectMetric(t, registry, latencyCountMetric+" 1")

	g.push(audioFrame())
	read(t, conn, ctx)
	expectMetric(t, registry, latencyCountMetric+" 2")
}

func TestPushToTalkMuteWhileSpeakingRecordsAnswerLatency(t *testing.T) {
	registry := newRegistry()
	g := newGemini(t)
	conn, ctx, _ := startMetricSession(t, g, registry, geminiStartFrame)

	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, appendAudio(pcm(16, 4800)))
	send(t, conn, ctx, `{"type":"session.input_audio.mute"}`)
	g.waitFor(3) // setup + audio + audioStreamEnd

	g.push(audioFrame())
	read(t, conn, ctx)
	g.push(audioFrame())
	read(t, conn, ctx)

	expectMetric(t, registry, latencyCountMetric+" 1")
}

func TestExpiredUserTurnDoesNotTimeLaterNarrationAsAnAnswer(t *testing.T) {
	shortUserTurn(t, 20*time.Millisecond)
	registry := newRegistry()
	g := newGemini(t)
	conn, ctx, _ := startMetricSession(t, g, registry, geminiStartFrame)

	send(t, conn, ctx, speechStarted)
	send(t, conn, ctx, speechStopped)
	send(t, conn, ctx, `{"type":"session.commentary.append","event_id":"c1","content":"Background update."}`)
	read(t, conn, ctx)
	g.waitFor(2) // userTurnTimeout fired and flushed commentary upstream

	g.push(audioFrame())
	read(t, conn, ctx)
	if strings.Contains(exposition(t, registry), latencyCountMetric) {
		t.Fatalf("narration after userTurnTimeout must not record answer latency:\n%s", exposition(t, registry))
	}
}
