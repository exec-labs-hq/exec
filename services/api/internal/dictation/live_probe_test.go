package dictation

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/voicelive"
)

// TestLiveTranscriptionTiming is opt-in and never prints audio, text, keys, or provider errors.
// From services/api, use an owner-approved real spoken recording, not generated silence:
// DICTATION_LIVE_PROBE=1 DICTATION_SPOKEN_PCM=/absolute/approved-24khz-mono-s16le.pcm \
// go test ./internal/dictation -run '^TestLiveTranscriptionTiming$' -count=1 -v
// Input must be raw 24 kHz mono signed 16-bit little-endian PCM, 15-130 seconds.
func TestLiveTranscriptionTiming(t *testing.T) {
	if os.Getenv("DICTATION_LIVE_PROBE") != "1" {
		t.Skip("live probe requires explicit opt-in and approved spoken PCM")
	}
	env, err := os.ReadFile("../../../../.env")
	if err != nil {
		t.Fatal("probe blocked: repository .env unavailable")
	}
	key := ""
	for _, line := range strings.Split(string(env), "\n") {
		name, value, ok := strings.Cut(strings.TrimPrefix(strings.TrimSpace(line), "export "), "=")
		if ok && strings.TrimSpace(name) == "GEMINI_API_KEY" {
			key = strings.Trim(strings.TrimSpace(value), "\"'")
		}
	}
	if key == "" {
		t.Fatal("probe blocked: GEMINI_API_KEY missing from repository .env")
	}
	file, err := os.Open(os.Getenv("DICTATION_SPOKEN_PCM"))
	if err != nil {
		t.Fatal("probe blocked: approved spoken PCM unavailable")
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil || stat.Size() < 15*bytesPerSecond || stat.Size() > 130*bytesPerSecond || stat.Size()%2 != 0 {
		t.Fatal("probe requires 15-130 seconds of 24 kHz mono signed 16-bit raw PCM")
	}
	ctx, stop := context.WithTimeout(context.Background(), 160*time.Second)
	defer stop()
	conn, _, err := websocket.Dial(ctx, voicelive.GeminiUpstreamURL, &websocket.DialOptions{HTTPHeader: http.Header{keyHeader: {key}}})
	if err != nil {
		t.Fatal("probe inconclusive: provider dial failed")
	}
	defer conn.CloseNow()
	conn.SetReadLimit(maxUpstreamBytes)
	write := func(data []byte) {
		t.Helper()
		if conn.Write(ctx, websocket.MessageText, data) != nil {
			t.Fatal("probe inconclusive: provider write failed")
		}
	}
	write(setupFrame(Model, ""))
	setupCtx, setupStop := context.WithTimeout(ctx, 10*time.Second)
	_, data, err := conn.Read(setupCtx)
	setupStop()
	var setup upstreamMessage
	if err != nil || json.Unmarshal(data, &setup) != nil || setup.SetupComplete == nil {
		t.Fatal("probe inconclusive: no setup completion")
	}
	start := time.Now()
	var ended atomic.Bool
	type totals struct {
		before, after, finalsBefore, complete int
		readFailed                            bool
	}
	done := make(chan totals, 1)
	go func() {
		stats := totals{}
		defer func() { done <- stats }()
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				stats.readFailed = true
				return
			}
			var frame struct {
				Error         json.RawMessage `json:"error"`
				ServerContent *struct {
					InputTranscription *struct {
						Text     string `json:"text"`
						Finished bool   `json:"finished"`
					} `json:"inputTranscription"`
					GenerationComplete bool `json:"generationComplete"`
				} `json:"serverContent"`
			}
			if json.Unmarshal(data, &frame) != nil || frame.Error != nil {
				stats.readFailed = true
				return
			}
			if frame.ServerContent == nil {
				continue
			}
			c := frame.ServerContent
			if c.InputTranscription != nil {
				before := !ended.Load()
				if before {
					stats.before++
					if c.InputTranscription.Finished {
						stats.finalsBefore++
					}
				} else {
					stats.after++
				}
				t.Logf("elapsed_ms=%d kind=inputTranscription before_activity_end=%t finished=%t text_bytes=%d", time.Since(start).Milliseconds(), before, c.InputTranscription.Finished, len(c.InputTranscription.Text))
			}
			if c.GenerationComplete {
				stats.complete++
				return
			}
		}
	}()
	write(activityFrame("activityStart"))
	audio := make([]byte, bytesPerSecond/10)
	ticker := time.NewTicker(100 * time.Millisecond)
	defer ticker.Stop()
	var sent int64
	for sent < stat.Size() {
		size := len(audio)
		if left := stat.Size() - sent; left < int64(size) {
			size = int(left)
		}
		n, err := file.Read(audio[:size])
		if err != nil || n != size {
			t.Fatal("probe inconclusive: PCM read failed")
		}
		select {
		case <-ticker.C:
		case <-ctx.Done():
			t.Fatal("probe inconclusive: send timeout")
		}
		write(audioFrame(base64.StdEncoding.EncodeToString(audio[:n])))
		sent += int64(n)
	}
	ended.Store(true)
	write(activityFrame("activityEnd"))
	t.Logf("elapsed_ms=%d kind=activityEnd audio_bytes=%d", time.Since(start).Milliseconds(), sent)
	select {
	case stats := <-done:
		t.Logf("before_chunks=%d before_finished_chunks=%d after_chunks=%d completion_frames=%d read_failed=%t", stats.before, stats.finalsBefore, stats.after, stats.complete, stats.readFailed)
		if stats.readFailed || stats.complete == 0 || stats.before+stats.after == 0 {
			t.Fatal("probe inconclusive: no completed transcription")
		}
	case <-ctx.Done():
		t.Fatal("probe inconclusive: completion timeout")
	}
}
