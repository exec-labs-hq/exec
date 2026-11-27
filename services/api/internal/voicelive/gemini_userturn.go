package voicelive

import "time"

// The person owns the floor while they speak and until the model has begun to answer them. Queued
// narration yields to that, because a narration turn sent now would cancel the answer the model is
// about to give. Three kinds of evidence say the person has the floor, from earliest to latest:
//
//   - speech_started / speech_stopped from the client's own voice detector. Only the client can tell
//     voice from room noise: in hands-free mode the microphone streams continuously, so audio
//     alone proves nothing. This is the only evidence before the provider has transcribed a word.
//   - an input transcript: the provider recognised words.
//   - mute after audio: a deliberate end of input (push-to-talk released).
//
// Every claim is bounded, so a client that never reports the end of speech, or a turn the model
// never answers, cannot hold narration back for good.
var (
	// userTurnTimeout bounds how long narration yields to a turn the model has not begun to answer.
	userTurnTimeout = 6 * time.Second
	// userSpeechBound bounds one reported stretch of speech with no end reported.
	userSpeechBound = 60 * time.Second
)

// userHeld reports whether queued narration must wait for the person. Caller holds mu.
func (s *geminiSession) userHeld() bool { return s.userPending || s.userSpeaking }

// userSpoke records evidence that the person has the floor and restarts the bound: a long
// utterance keeps ownership while it continues. Caller holds mu.
func (s *geminiSession) userSpoke() {
	s.status = "" // a progress note said after the person speaks would answer a question they did not ask
	s.userTurn++
	turn := s.userTurn
	s.userPending = true
	if s.userTimer != nil {
		s.userTimer.Stop()
	}
	window := userTurnTimeout
	if s.userSpeaking {
		window = userSpeechBound
	}
	s.userTimer = time.AfterFunc(window, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.userTurn == turn && s.userHeld() {
			s.userPending, s.userSpeaking = false, false
			s.clearAnswerDue()
			s.tryFlush(s.base)
		}
	})
}

// userSpeechStarted and userSpeechStopped carry the client's voice detector. A start while the
// input is muted cannot be real speech, so it is ignored. Caller holds mu.
func (s *geminiSession) userSpeechStarted() {
	if s.muted {
		return
	}
	s.userSpeaking = true
	s.clearAnswerDue()
	s.clientSpoke()
	s.speechTurn = s.userTurn
}

// userSpeechStopped ends a reported stretch of speech; an answer is now due unless the model is
// already answering that same stretch of speech. Caller holds mu.
func (s *geminiSession) userSpeechStopped() {
	if s.userSpeaking {
		s.userSpeaking = false
		if s.generating && s.responseTurn >= s.speechTurn {
			if !s.userPending && s.userTimer != nil {
				s.userTimer.Stop()
			}
			return
		}
		s.clientSpoke()
		s.armAnswerDue()
	}
}

func (s *geminiSession) clientSpoke() {
	s.userSpoke()
	s.clientTurn = s.userTurn
}

// Only new model output answers a newer client turn. A tail packet, interruption, or completion
// from the old response cannot give away the floor after the person finishes their next question.
func (s *geminiSession) modelAnswered() {
	if !s.generating {
		s.responseTurn = s.userTurn
	}
	s.responseOver()
}

func (s *geminiSession) responseOver() {
	if s.clientTurn <= s.responseTurn {
		s.userTurnOver()
	}
}

// userTurnOver releases the claim on an answer: the model began one, the turn completed or was
// interrupted (a replacement turn re-arms on its own speech), or the connection was replaced.
// Speech still reported as in progress keeps the floor. Caller holds mu.
func (s *geminiSession) userTurnOver() {
	s.userPending = false
	if !s.userSpeaking && s.userTimer != nil {
		s.userTimer.Stop()
	}
}
