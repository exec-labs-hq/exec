package voicelive

import "time"

// awaitResultTimeout bounds how long queued narration yields to a tool result the voice has not
// started speaking, so a result that never speaks cannot hold narration back forever.
var awaitResultTimeout = 10 * time.Second

// awaitResult reserves the next generation for the voice's answer to a tool result. Caller holds mu.
func (s *geminiSession) awaitResult() {
	s.awaiting = true
	if s.awaitTimer != nil {
		s.awaitTimer.Stop()
	}
	s.awaitTimer = time.AfterFunc(awaitResultTimeout, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.awaiting {
			s.awaiting = false
			s.tryFlush(s.base)
		}
	})
}

// outputStarted ends the reservation: the voice is now speaking. Caller holds mu.
func (s *geminiSession) outputStarted() {
	s.awaiting = false
	if s.awaitTimer != nil {
		s.awaitTimer.Stop()
	}
}

func (s *geminiSession) stopAwait() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.awaiting = false
	if s.awaitTimer != nil {
		s.awaitTimer.Stop()
	}
	s.userTurnOver()
}
