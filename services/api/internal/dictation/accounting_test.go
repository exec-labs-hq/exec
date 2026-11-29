package dictation

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/usage"
)

type blockedRecorder struct {
	active  atomic.Int32
	peak    atomic.Int32
	started chan struct{}
	unblock chan struct{}
}

func (b *blockedRecorder) RecordRealtime(_ context.Context, _ string, _ []usage.RealtimeEvent) error {
	active := b.active.Add(1)
	defer b.active.Add(-1)
	for old := b.peak.Load(); active > old && !b.peak.CompareAndSwap(old, active); old = b.peak.Load() {
	}
	b.started <- struct{}{}
	<-b.unblock
	return nil
}

func TestCancelledTakeFloodBoundsAccountingAndRefusesBeforeAudio(t *testing.T) {
	// Reserve a ledger slot before accepting audio, including across cancelled takes.
	const bound, flood = 16, 64
	recorder := &blockedRecorder{started: make(chan struct{}, flood), unblock: make(chan struct{})}
	defer close(recorder.unblock)
	var logs bytes.Buffer
	r := newRig(t, func(c *Config) {
		c.Recorder = recorder
		c.Logger = slog.New(slog.NewTextHandler(&logs, nil))
	}, "")
	cancelTake := func(i int) {
		r.send(map[string]any{"type": "take.start", "take": fmt.Sprintf("flood-%d", i)})
		r.audio(4800)
		r.send(map[string]any{"type": "take.cancel"})
	}
	for i := 0; i < bound; i++ {
		cancelTake(i)
	}
	for i := 0; i < bound; i++ {
		select {
		case <-recorder.started:
		case <-time.After(3 * time.Second):
			t.Fatal("accounting did not start")
		}
	}
	for i := bound; i < flood; i++ {
		cancelTake(i)
	}
	// This sentinel is handled after all flood frames, with no timing assumption.
	r.send(map[string]any{"type": "take.start"})
	refusals := 0
	for {
		got := r.read()
		if got.Code == codeProtocol {
			break
		}
		if got.Type != frameError || got.Code != "accounting_busy" || got.Take == "" {
			t.Fatalf("unexpected refusal kind=%q code=%q", got.Type, got.Code)
		}
		refusals++
	}
	if peak := recorder.peak.Load(); peak > bound {
		t.Errorf("in-flight accounting peak = %d, bound = %d", peak, bound)
	}
	if refusals != flood-bound {
		t.Errorf("refused takes = %d, want %d", refusals, flood-bound)
	}
	if !r.metric(`exec_api_dictation_takes_total{outcome="accounting_busy"} 48`) {
		t.Error("accounting refusal metric missing")
	}
	if !strings.Contains(logs.String(), "dictation accounting full") || strings.Contains(logs.String(), "flood-") {
		t.Error("accounting refusal must log a closed reason without take content")
	}
}

func TestEmptyCancelledTakesReleaseAccountingCapacity(t *testing.T) {
	r := newRig(t, nil, "")
	for i := 0; i < 32; i++ {
		r.send(map[string]any{"type": "take.start", "take": fmt.Sprintf("empty-%d", i)})
		r.send(map[string]any{"type": "take.cancel"})
	}
	if got := r.speak("after-empty"); got.Type != frameFinal || got.Take != "after-empty" {
		t.Fatalf("empty takes leaked accounting capacity: kind=%q code=%q", got.Type, got.Code)
	}
}

type failingRecorder struct{}

func (failingRecorder) RecordRealtime(context.Context, string, []usage.RealtimeEvent) error {
	return errors.New("private recorder payload")
}

func TestAccountingFailureReleasesReservationWithoutLoggingErrorText(t *testing.T) {
	var logs bytes.Buffer
	accounting := make(chan struct{}, 1)
	accounting <- struct{}{}
	s := &session{cfg: Config{Recorder: failingRecorder{}, Logger: slog.New(slog.NewTextHandler(&logs, nil))}, accounting: accounting}
	s.record(context.Background(), &take{accounting: true, audioBytes: 4800})
	select {
	case accounting <- struct{}{}:
	case <-time.After(time.Second):
		t.Fatal("completed recorder retained capacity")
	}
	if !strings.Contains(logs.String(), "usage_record_failed") || strings.Contains(logs.String(), "private recorder payload") {
		t.Fatal("usage failure must log only a closed reason")
	}
}
