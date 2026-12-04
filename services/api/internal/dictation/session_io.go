package dictation

import (
	"context"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/metrics"
	"github.com/google/uuid"
)

// noteTake retires a Google session that has served enough takes or lived long enough.
func (s *session) noteTake() {
	if s.up == nil {
		return
	}
	s.up.takes++
	if s.up.takes >= s.cfg.MaxTakesPerUpstream || time.Since(s.up.born) >= s.cfg.MaxUpstreamAge {
		s.dropUpstream()
	}
}

func (s *session) send(ctx context.Context, frame serverFrame) {
	ctx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	_ = s.client.Write(ctx, websocket.MessageText, encode(frame))
}

// maxAccountingInFlight caps active takes plus detached ledger writes across the relay.
const maxAccountingInFlight = 16

func (s *session) admitAccounting(ctx context.Context, id string) bool {
	if s.cfg.Recorder == nil {
		return true
	}
	select {
	case s.accounting <- struct{}{}:
		return true
	default:
		s.cfg.Logger.WarnContext(ctx, "dictation accounting full", "code", codeAccountingBusy)
		s.cfg.Metrics.Inc(metrics.APIDictationTakesTotal, metrics.Labels{"outcome": codeAccountingBusy})
		s.send(ctx, serverFrame{Type: frameError, Take: id, Code: codeAccountingBusy})
		return false
	}
}

// record reports a take's audio for billing. It runs off the session goroutine and is bounded, so
// a slow database delays nothing the person can feel, and a failure is logged, never shown.
func (s *session) record(ctx context.Context, t *take) {
	if !t.accounting {
		return
	}
	if t.audioBytes == 0 {
		<-s.accounting
		return
	}
	events := usageEvent(uuid.NewString(), t.audioBytes)
	go func(ctx context.Context) {
		defer func() { <-s.accounting }()
		ctx, stop := context.WithTimeout(ctx, 5*time.Second)
		defer stop()
		if err := s.cfg.Recorder.RecordRealtime(ctx, s.userID, events); err != nil {
			s.cfg.Logger.WarnContext(ctx, "dictation usage not recorded", "code", "usage_record_failed")
		}
	}(context.WithoutCancel(ctx))
}

// finish ends the current take, if any. An empty outcome means the provider completed.
// An unsuccessful streaming take leaves Google mid-turn, so its connection is replaced.
func (s *session) finish(ctx context.Context, outcome, code string) {
	t := s.take
	if t == nil {
		return
	}
	s.take = nil
	s.final.Stop()
	if t.batchStop != nil {
		t.batchStop()
	}
	text := strings.TrimSpace(t.text.String())
	completed := outcome == ""
	if completed {
		outcome = outcomeOK
		if text == "" {
			outcome = outcomeEmpty
		}
		s.cfg.Metrics.Observe(metrics.APIDictationFinalizeSeconds, time.Since(t.releasedAt).Seconds(), nil)
	}
	if s.cfg.TranscribePCM != nil && !t.releasedAt.IsZero() && t.audioBytes > 0 {
		s.cfg.Metrics.Observe(metrics.APIOssOpenrouterDictationFinalizeSeconds,
			time.Since(t.releasedAt).Seconds(), metrics.Labels{"outcome": outcome})
	}
	// The wire response makes this outcome observable to the caller. Count it
	// before the write wakes a client that can immediately scrape the metrics.
	s.cfg.Metrics.Inc(metrics.APIDictationTakesTotal, metrics.Labels{"outcome": outcome})
	if completed {
		s.send(ctx, serverFrame{Type: frameFinal, Take: t.id, Text: text})
		s.noteTake()
	} else {
		if code != "" {
			s.send(ctx, serverFrame{Type: frameError, Take: t.id, Code: code})
		}
		s.dropUpstream()
	}
	s.record(ctx, t)
	if s.up == nil && ctx.Err() == nil && outcome != outcomeGone {
		s.warm(ctx)
	}
}
