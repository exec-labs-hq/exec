package voicelive

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"mime"
	"time"

	"github.com/coder/websocket"
)

type geminiTranscription struct {
	Text        string `json:"text"`
	StartOffset any    `json:"startOffset"`
	EndOffset   any    `json:"endOffset"`
}

type geminiContent struct {
	ModelTurn *struct {
		Parts []struct {
			InlineData *struct {
				MimeType string `json:"mimeType"`
				Data     string `json:"data"`
			} `json:"inlineData"`
		} `json:"parts"`
	} `json:"modelTurn"`
	InputTranscription  *geminiTranscription `json:"inputTranscription"`
	OutputTranscription *geminiTranscription `json:"outputTranscription"`
	Interrupted         bool                 `json:"interrupted"`
	TurnComplete        bool                 `json:"turnComplete"`
}

type geminiServerMessage struct {
	Error         json.RawMessage `json:"error"`
	SetupComplete *struct{}       `json:"setupComplete"`
	ServerContent *geminiContent  `json:"serverContent"`
	ToolCall      *struct {
		FunctionCalls []rawCall `json:"functionCalls"`
	} `json:"toolCall"`
	ToolCallCancellation *struct {
		IDs []string `json:"ids"`
	} `json:"toolCallCancellation"`
	GoAway *struct {
		TimeLeft any `json:"timeLeft"`
	} `json:"goAway"`
	SessionResumptionUpdate *struct {
		NewHandle string `json:"newHandle"`
		Resumable bool   `json:"resumable"`
	} `json:"sessionResumptionUpdate"`
}

func (s *geminiSession) conn() (*websocket.Conn, bool, time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.up, s.ready, s.drainBy
}

func (s *geminiSession) readUpstream(ctx context.Context) string {
	for {
		conn, ready, drainBy := s.conn()
		readCtx, stop := ctx, func() {}
		if !ready {
			readCtx, stop = context.WithTimeout(ctx, startTimeout)
		}
		stopDrain := func() {}
		if !drainBy.IsZero() {
			readCtx, stopDrain = context.WithDeadline(readCtx, drainBy)
		}
		_, data, err := conn.Read(readCtx)
		stopDrain()
		stop()
		if err != nil {
			if ctx.Err() != nil {
				return "upstream_closed"
			}
			// The warning period ran out without a safe boundary: rotate now with the latest handle.
			expired := !drainBy.IsZero() && !time.Now().Before(drainBy)
			if s.resume(ctx, expired) {
				continue
			}
			if expired {
				return "session_expired"
			}
			return "upstream_closed"
		}
		switch s.handleUpstream(ctx, data) {
		case "go_away":
			if !s.resume(ctx, false) {
				return "session_expired"
			}
		case "client_closed":
			return "client_closed"
		}
	}
}

// handleUpstream translates one Gemini message to desktop frames. It returns "go_away" at the safe
// boundary of a planned rotation (see gemini_resume.go) and "client_closed" when the desktop cannot
// be written to.
func (s *geminiSession) handleUpstream(ctx context.Context, data []byte) string {
	var m geminiServerMessage
	if json.Unmarshal(data, &m) != nil {
		return ""
	}
	var frames [][]byte
	s.mu.Lock()
	switch {
	case len(m.Error) > 0 && string(m.Error) != "null":
		// Provider error text never leaves this process: the session ends with a generic error.
		s.fatal("provider_error")
	case m.SetupComplete != nil:
		s.ready = true
		if !s.started {
			s.started = true
			frames = append(frames, marshal(map[string]any{"type": "session.started", "session": map[string]any{"id": "gemini"}}))
		}
		s.flushPending(ctx)
		s.tryFlush(ctx)
	case m.ServerContent != nil:
		frames = s.content(ctx, m.ServerContent)
	case m.ToolCall != nil:
		s.clearAnswerDueForTurn()
		s.modelAnswered() // a tool call is the model answering
		events, refused := s.tools.accept(m.ToolCall.FunctionCalls, marshal)
		if s.tools.invalid {
			s.fatal("invalid_tool_call")
		}
		frames = events
		s.sendToolResponses(ctx, refused)
	case m.ToolCallCancellation != nil:
		cancelled, ready := s.tools.cancel(m.ToolCallCancellation.IDs)
		s.sendToolResponses(ctx, ready)
		if len(cancelled) > 0 {
			frames = append(frames, marshal(map[string]any{"type": "session.tool_call.cancelled", "call_ids": cancelled}))
		}
		s.tryFlush(ctx)
	case m.SessionResumptionUpdate != nil:
		u := m.SessionResumptionUpdate
		s.resumable = u.Resumable && u.NewHandle != "" && len(u.NewHandle) <= maxHandleBytes
		if s.resumable {
			s.handle = u.NewHandle
		}
	case m.GoAway != nil:
		s.planRotation(m.GoAway.TimeLeft)
	}
	rotate := s.readyToRotate()
	s.mu.Unlock()
	if !s.toClient(ctx, frames...) {
		return "client_closed"
	}
	if rotate {
		return "go_away"
	}
	return ""
}

// content handles serverContent. Caller holds mu.
func (s *geminiSession) content(ctx context.Context, c *geminiContent) [][]byte {
	var frames [][]byte
	if c.Interrupted {
		s.clearAnswerDueForTurn()
		s.responseOver()
		s.generating = false
		s.interrupted = true
		s.outputStarted()
		if s.unstarted != nil {
			s.unstarted.sent = false
		}
		s.queue = afterInterruption(s.queue)
		s.status = ""
		frames = append(frames, marshal(map[string]any{"type": "session.interrupted"}))
	}
	if c.InputTranscription != nil && c.InputTranscription.Text != "" {
		t := c.InputTranscription
		if !s.generating {
			s.userSpoke() // late words of a turn already being answered own nothing
		}
		start, end, exact := s.in.span(t.StartOffset, t.EndOffset, s.inputBytes/pcmBytesPerMS)
		frames = append(frames, transcriptFrame("session.input_transcript.delta", t.Text, start, end, exact))
	}
	if c.ModelTurn != nil {
		for _, part := range c.ModelTurn.Parts {
			if d := part.InlineData; d != nil && d.Data != "" {
				n, ok := checkOutputPCM(d.MimeType, d.Data)
				if !ok {
					s.fatal("invalid_audio_output")
					continue
				}
				s.recordAnswerLatency()
				s.modelAnswered()
				s.generating = true
				s.outputStarted()
				s.finishResult()
				s.outputBytes += n
				frames = append(frames, marshal(map[string]any{"type": "session.output_audio.delta", "delta": d.Data}))
			}
		}
	}
	if c.OutputTranscription != nil && c.OutputTranscription.Text != "" {
		t := c.OutputTranscription
		s.modelAnswered()
		s.generating = true
		s.outputStarted()
		start, end, exact := s.out.span(t.StartOffset, t.EndOffset, s.outputBytes/pcmBytesPerMS)
		frames = append(frames, transcriptFrame("session.output_transcript.delta", t.Text, start, end, exact))
	}
	if c.TurnComplete {
		s.finishResult()
		s.clearAnswerDueForTurn()
		s.responseOver()
		s.generating = false
		s.interrupted = false
		// A tool-call turn can complete after its answer was sent. Keep the reservation until
		// result text/audio arrives or its bounded wait expires, so narration cannot cut it off.
		frames = append(frames, marshal(map[string]any{"type": "session.usage.updated",
			"usage": map[string]any{"seconds": float64(s.inputBytes) / (sampleRate * 2)}}))
		s.tryFlush(ctx)
	}
	return frames
}

// transcriptFrame never claims exact timing it does not have: offset_source says which it is.
func transcriptFrame(kind, text string, start, end int64, exact bool) []byte {
	source := "pcm_clock"
	if exact {
		source = "provider"
	}
	return marshal(map[string]any{"type": kind, "delta": text, "start_ms": start, "end_ms": end, "offset_source": source})
}

// checkOutputPCM accepts only 24 kHz PCM16 that is valid base64 with whole samples.
func checkOutputPCM(mimeType, data string) (int64, bool) {
	media, params, err := mime.ParseMediaType(mimeType)
	if err != nil || media != "audio/pcm" {
		return 0, false
	}
	for k, v := range params {
		if k != "rate" || v != "24000" {
			return 0, false
		}
	}
	pcm, err := base64.StdEncoding.DecodeString(data)
	if err != nil || len(pcm) == 0 || len(pcm)%2 != 0 {
		return 0, false
	}
	return int64(len(pcm)), true
}
