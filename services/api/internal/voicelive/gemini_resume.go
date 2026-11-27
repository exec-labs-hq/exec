package voicelive

import (
	"context"
	"time"
)

// Planned rotation. The provider's goAway says the connection ends in timeLeft; the connection keeps
// working until then. The relay waits for a safe boundary (nothing generating, no tool call open or
// held, no user turn still waiting for its first answer, and the provider reporting a resumable
// state) so an active reply or an unanswered question is not abandoned, and
// rotates at the latest goAwayMargin before the connection ends, never waiting more than
// goAwayMaxWait. A warning with no usable timeLeft gets goAwayFallback.
const (
	goAwayMargin   = time.Second
	goAwayMaxWait  = 15 * time.Second
	goAwayFallback = 3 * time.Second
)

// unknownOutcome is the answer for a call that was handed to the desktop and never reported back
// before a reconnect. It is neither "failed" nor "cancelled by the person": the call may have run.
// The relay never replays it and never claims it was undone.
const unknownOutcome = "The voice connection was interrupted before this tool call reported back. " +
	"Its result is unknown: it may or may not have completed. Do not assume either; say it is unconfirmed and check before trying again."

// planRotation records the earliest rotation deadline from a goAway. Caller holds mu.
func (s *geminiSession) planRotation(timeLeft any) {
	wait := goAwayFallback
	if ms, ok := parseDurationMS(timeLeft); ok {
		wait = time.Duration(ms)*time.Millisecond - goAwayMargin
	}
	deadline := time.Now().Add(min(max(wait, 0), goAwayMaxWait))
	if s.drainBy.IsZero() || deadline.Before(s.drainBy) {
		s.drainBy = deadline
	}
}

// rotationPending reports whether a resumable planned rotation is waiting for a safe boundary. Caller holds mu.
func (s *geminiSession) rotationPending() bool {
	return !s.drainBy.IsZero() && s.resumable && s.handle != "" && s.resumes < maxResumes
}

// readyToRotate reports whether a planned rotation can happen now without losing work. Caller holds mu.
func (s *geminiSession) readyToRotate() bool {
	idle := !s.generating && !s.interrupted && !s.awaiting && !s.userHeld() && len(s.tools.calls) == 0 && len(s.tools.buffered) == 0
	return !s.drainBy.IsZero() && s.ready && s.resumable && s.handle != "" && idle
}

// resume reconnects with the server's resumption handle, at most maxResumes times (a policy bound
// per bounded session, not a provider limit). It never replays sent audio or tool side effects:
// calls still open are answered "unknown outcome", answers already produced locally are delivered as
// they are, and new input waits in a bounded queue during reconnection. Normally the provider must
// say the state is resumable. force is the planned-rotation deadline, where the connection is about
// to end anyway: the last good handle is used even if the provider has since reported a
// non-resumable state, which the documentation says can lose some data. Without a handle the
// session ends cleanly. Whether the provider accepts answers for these call IDs after resuming is
// not documented; if it refuses them, the session ends visibly with provider_error.
func (s *geminiSession) resume(ctx context.Context, force bool) bool {
	s.mu.Lock()
	if (!s.resumable && !force) || s.handle == "" || s.resumes >= maxResumes {
		s.mu.Unlock()
		return false
	}
	handle, old := s.handle, s.up
	s.resumes++
	s.handle, s.resumable = "", false
	s.drainBy = time.Time{}
	s.up, s.ready, s.generating = nil, false, false
	s.interrupted = false
	if s.unstarted != nil && s.unstarted.sent {
		s.unstarted = nil // resumed context may contain the dispatched prompt; never replay it blindly
	}
	s.status = ""
	s.outputStarted()
	s.clearAnswerDue()
	s.userTurnOver()
	// Provider transcript offsets are only known relative to the first connection (see roleClock).
	s.in.afterResume()
	s.out.afterResume()
	retired := s.tools.cancelAll()
	cancelled := make([]string, 0, len(retired))
	for _, call := range retired {
		cancelled = append(cancelled, call.id)
	}
	s.retired = append(s.retired, retired...)
	if len(s.retired) > maxOpenCalls {
		s.retired = s.retired[len(s.retired)-maxOpenCalls:]
	}
	s.mu.Unlock()
	if old != nil {
		_ = old.CloseNow()
	}
	if len(cancelled) > 0 {
		s.toClient(ctx, marshal(map[string]any{"type": "session.tool_call.cancelled", "call_ids": cancelled}))
	}
	setup, err := s.start.frame(handle)
	if err != nil {
		return false
	}
	dialCtx, stop := context.WithTimeout(ctx, startTimeout)
	defer stop()
	conn, err := dialGemini(dialCtx, s.cfg, setup)
	if err != nil {
		return false
	}
	s.mu.Lock()
	s.up = conn
	s.mu.Unlock()
	return true
}
