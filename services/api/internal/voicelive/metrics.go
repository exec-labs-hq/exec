package voicelive

import (
	"time"

	"github.com/exec/api/internal/metrics"
)

// endReasonLabel maps a session's end reason to the catalog's closed set. A
// reason this mapping does not know is "other", so a new reason is counted
// rather than lost while the catalog catches up.
func endReasonLabel(reason string) string {
	switch reason {
	case "client_closed", "idle", "session_limit", "session_expired", "go_away", "upstream_closed", "provider_error", "open_failed", "busy", "protocol_error":
		return reason
	case "invalid_audio", "audio_overflow", "invalid_audio_output", "invalid_tool_call", "upstream_write_failed":
		return "protocol_error"
	default:
		return "other"
	}
}

func (r *Relay) recordEnd(reason string) {
	r.cfg.Metrics.Inc(metrics.APIVoiceSessionsTotal, metrics.Labels{"end_reason": endReasonLabel(reason)})
}

// recordSession counts how a started session ended and how long it lasted.
func (r *Relay) recordSession(reason string, started time.Time) {
	r.recordEnd(reason)
	r.cfg.Metrics.Observe(metrics.APIVoiceSessionDurationSeconds, time.Since(started).Seconds(), nil)
}

// recordRefusal counts a session turned away before it began.
func (r *Relay) recordRefusal(reason string) {
	r.cfg.Metrics.Inc(metrics.APIVoiceSessionsTotal, metrics.Labels{"end_reason": endReasonLabel(reason)})
}

// armAnswerDue starts timing the model's spoken answer to the current user turn. Caller holds mu.
func (s *geminiSession) armAnswerDue() {
	s.answerDueAt = time.Now()
	s.answerDueTurn = s.userTurn
}

// clearAnswerDue cancels any pending answer latency measurement. Caller holds mu.
func (s *geminiSession) clearAnswerDue() {
	s.answerDueAt = time.Time{}
	s.answerDueTurn = 0
}

// clearAnswerDueForTurn clears answerDueAt unless the event belongs to an older generation that
// finished or was interrupted after the person already completed a newer turn. Caller holds mu.
func (s *geminiSession) clearAnswerDueForTurn() {
	if (s.generating || s.interrupted) && s.responseTurn < s.answerDueTurn {
		return
	}
	s.clearAnswerDue()
}

// recordAnswerLatency times the first audio of an answer from the moment the person stopped
// speaking. It records once per stretch of speech, and nothing for audio that answers no one
// (narration, a late tail from a previous turn). Caller holds mu.
func (s *geminiSession) recordAnswerLatency() {
	if s.answerDueAt.IsZero() {
		return
	}
	if s.generating && s.responseTurn < s.answerDueTurn {
		return
	}
	s.cfg.Metrics.Observe(metrics.APIVoiceResponseLatencySeconds, time.Since(s.answerDueAt).Seconds(), nil)
	s.clearAnswerDue()
}
