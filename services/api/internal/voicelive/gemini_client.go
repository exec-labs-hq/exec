package voicelive

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

type clientFrame struct {
	Type    string `json:"type"`
	EventID string `json:"event_id"`
	Audio   string `json:"audio"`
	Content string `json:"content"`
	// Result marks a commentary update as a worker's report on a request the person made.
	Result bool   `json:"result"`
	Image  string `json:"image"`
	Item   struct {
		CallID string `json:"call_id"`
		Output string `json:"output"`
	} `json:"item"`
}

func (s *geminiSession) readClient(ctx context.Context, lastClient *atomic.Int64) string {
	for {
		kind, data, err := s.client.Read(ctx)
		if err != nil {
			return "client_closed"
		}
		lastClient.Store(time.Now().UnixNano())
		if kind != websocket.MessageText || !allowedClientEvent(data) {
			reject(ctx, s.client, "unsupported_event", "That message is not supported.")
			continue
		}
		var frame clientFrame
		if json.Unmarshal(data, &frame) != nil {
			continue
		}
		if frame.Type == "session.close" {
			return "client_closed"
		}
		if ack := s.handleClient(ctx, frame); ack != nil && !s.toClient(ctx, ack) {
			return "client_closed"
		}
	}
}

// handleClient applies one client event and returns a frame to send back, if any.
func (s *geminiSession) handleClient(ctx context.Context, f clientFrame) []byte {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch f.Type {
	case "session.input_audio.append":
		if s.muted {
			return nil // intentionally ignored while muted
		}
		pcm, err := base64.StdEncoding.DecodeString(f.Audio)
		if err != nil || len(pcm) == 0 || len(pcm)%2 != 0 {
			s.fatal("invalid_audio")
			return nil
		}
		if !s.ready {
			if len(s.pending) >= maxPendingChunk || s.pendingSize+len(pcm) > maxPendingBytes {
				s.fatal("audio_overflow")
				return nil
			}
			s.pending = append(s.pending, pendingPCM{data: f.Audio, n: len(pcm)})
			s.pendingSize += len(pcm)
			s.audioSince = true
			return nil
		}
		if s.sendUp(ctx, audioMessage(f.Audio)) {
			s.inputBytes += int64(len(pcm))
			s.audioSince = true
		}
	case "session.input_audio.mute":
		if !s.muted {
			s.muted = true
			wasSpeaking := s.userSpeaking
			spoke := s.audioSince || wasSpeaking
			s.audioSince, s.userSpeaking = false, false
			if spoke {
				s.clientSpoke() // the person ended their input: an answer is due
			}
			if wasSpeaking && (!s.generating || s.responseTurn < s.speechTurn) {
				s.armAnswerDue()
			} else if spoke && !s.answerDueAt.IsZero() {
				s.answerDueTurn = s.userTurn
			}
			if !s.ready {
				if n := len(s.pending); n == 0 || !s.pending[n-1].end {
					if n >= maxPendingChunk {
						s.fatal("audio_overflow")
						return nil
					}
					s.pending = append(s.pending, pendingPCM{end: true})
				}
			} else {
				s.sendUp(ctx, map[string]any{"realtimeInput": map[string]any{"audioStreamEnd": true}})
			}
		}
	case "session.input_image.append":
		s.handleImage(ctx, f)
	case "session.input_audio.unmute":
		s.muted = false
	case "session.input_audio.speech_started":
		if !s.muted {
			s.in.speechStarted(s.inputBytes / pcmBytesPerMS)
		}
		s.userSpeechStarted()
	case "session.input_audio.speech_stopped":
		s.userSpeechStopped()
	case "session.thinking.append", "session.instructions.append", "session.commentary.append", "session.status.append":
		return s.handleAppend(ctx, f)
	case "response.item.create":
		s.sendToolResponses(ctx, s.tools.answer(f.Item.CallID, f.Item.Output))
		s.tryFlush(ctx)
	case "response.create":
		// Gemini continues by itself once tool answers arrive; only release answers held for a batch.
		s.sendToolResponses(ctx, s.tools.flush())
	}
	return nil
}

const maxStatusBytes = 1 << 10

func (s *geminiSession) handleAppend(ctx context.Context, f clientFrame) []byte {
	kind := strings.Split(f.Type, ".")[1]
	content := strings.TrimSpace(f.Content)
	limit := maxAppendBytes
	if kind == "status" {
		limit = maxStatusBytes
	}
	if len(content) > limit {
		return marshal(map[string]any{"type": "error", "error": map[string]any{
			"code": "append_too_long", "message": "That update is too long.", "client_event_id": f.EventID}})
	}
	switch {
	case content == "":
	case kind == "commentary":
		// Commentary is lesson lines and results the person must hear, so it is never dropped to
		// make room: a full queue refuses the new line with an error the caller can see, and the
		// lines already accepted are all still spoken in order.
		if len(s.queue) >= maxQueued {
			return marshal(map[string]any{"type": "error", "error": map[string]any{
				"code": "commentary_queue_full", "message": "Too many updates are waiting to be spoken.", "client_event_id": f.EventID}})
		}
		s.queue = append(s.queue, narration{text: content, result: f.Result})
		s.status = "" // a result supersedes a progress note that has not been said yet
		s.tryFlush(ctx)
	case kind == "status":
		// A progress note is only worth hearing now: it replaces the one before it, is never queued,
		// and is ignored while a result waits (the result is the news) or the person has the floor.
		if len(s.queue) == 0 && !s.userHeld() {
			s.status = content
			s.tryFlush(ctx)
		}
	default:
		// Thinking and instructions must stay silent, and a live text message would start a reply,
		// so they ride along with the next narration instead. They are intentionally lossy: progress
		// is only worth hearing now, so beyond maxBackground the oldest is dropped. Nothing delivers
		// them without a later narration (see docs/contracts/api.md); task_status is authoritative.
		s.background = append(s.background, content)
		if len(s.background) > maxBackground {
			s.background = s.background[1:]
		}
	}
	return marshal(map[string]any{"type": "session." + kind + ".appended", "client_event_id": f.EventID})
}
