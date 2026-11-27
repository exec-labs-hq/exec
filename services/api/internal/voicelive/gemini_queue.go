package voicelive

import (
	"context"
	"slices"
	"strings"
)

// narration is one spoken update waiting for a generation boundary.
type narration struct {
	text string
	// result marks a worker's report on a request the person made. The person is owed it, so it is
	// said even when they spoke over the voice first. Everything else (a lesson line, a note about
	// nobody in particular) is only worth hearing at its own moment.
	result bool
}

// One dispatched result has its own slot in addition to the bounded waiting queue. A transcript
// alone does not prove audio began. Only an explicit interruption makes this slot eligible again.
type unstartedResult struct {
	text string
	sent bool
}

// afterInterruption is the queue once the person has spoken over the voice: only results remain.
func afterInterruption(queue []narration) []narration {
	return slices.DeleteFunc(queue, func(n narration) bool { return !n.result })
}

func (s *geminiSession) finishResult() {
	if s.unstarted != nil && s.unstarted.sent {
		s.unstarted = nil
	}
}

// tryFlush speaks the next queued narration if the voice is idle. Caller holds mu.
func (s *geminiSession) tryFlush(ctx context.Context) {
	if !s.ready || s.generating || s.interrupted || s.awaiting || s.userHeld() || len(s.tools.calls) > 0 || (s.unstarted == nil && len(s.queue) == 0 && s.status == "") {
		return
	}
	if s.rotationPending() {
		s.status = ""
		return
	}
	fromQueue := s.unstarted == nil && len(s.queue) > 0
	prompt := statusPrefix + s.status
	if s.unstarted != nil {
		prompt = narrationPrefix + s.unstarted.text
	} else if fromQueue {
		prompt = narrationPrefix + s.queue[0].text
	}
	if len(s.background) > 0 {
		prompt = contextPrefix + strings.Join(s.background, "\n") + "\n\n" + prompt
	}
	if !s.sendUp(ctx, map[string]any{"clientContent": map[string]any{
		"turns":        []map[string]any{{"role": "user", "parts": []map[string]any{{"text": prompt}}}},
		"turnComplete": true,
	}}) {
		return
	}
	if fromQueue {
		next := s.queue[0]
		s.queue = s.queue[1:]
		if next.result {
			s.unstarted = &unstartedResult{text: next.text}
		}
	}
	if s.unstarted != nil {
		s.unstarted.sent = true
	}
	s.status = ""
	s.background = nil
	s.clearAnswerDue()
	s.responseTurn = s.userTurn
	s.generating = true
}
