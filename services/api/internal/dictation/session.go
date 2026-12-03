package dictation

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/exec/api/internal/metrics"
)

var (
	errUpstreamReported = errors.New("upstream reported an error")
	errUpstreamNotReady = errors.New("upstream is not ready")
)

// Outcome labels of exec_api_dictation_takes_total.
const (
	outcomeOK       = "ok"
	outcomeEmpty    = "empty"
	outcomeUpstream = "upstream_error"
	outcomeTimeout  = "timeout"
	outcomeTooLong  = "too_long"
	outcomeInvalid  = "invalid_audio"
	outcomeCancel   = "cancelled"
	outcomeGone     = "client_gone"
	outcomeBusy     = "busy"
)

type take struct {
	id         string
	accounting bool
	finishing  bool
	audioBytes int
	text       strings.Builder
	releasedAt time.Time
}

// queued is a frame waiting for Google's setup to finish. A person who starts talking the instant
// the key goes down is not made to wait for it: their audio is held and sent in order once ready.
type queued struct {
	data    []byte
	release bool
}

// session owns one desktop socket and its Google connection. Everything runs on one goroutine
// (run), so its state needs no lock; only the two readers run beside it and hand over by channel.
type session struct {
	cfg    Config
	client *websocket.Conn
	userID string
	lang   string

	up         *upstream
	ready      bool
	pending    []queued
	take       *take
	final      *time.Timer
	accounting chan struct{}
}

func newSession(cfg Config, client *websocket.Conn, userID, lang string) *session {
	return &session{cfg: cfg, client: client, userID: userID, lang: lang}
}

func (s *session) run(ctx context.Context) {
	frames := s.readClient(ctx)
	idle := time.NewTimer(s.cfg.IdleTimeout)
	defer idle.Stop()
	s.final = time.NewTimer(time.Hour)
	s.final.Stop()
	defer s.final.Stop()
	// A warm connection is what makes the first release fast.
	s.warm(ctx)
	defer s.dropUpstream()
	for {
		var upstreamEvents <-chan upstreamEvent
		if s.up != nil {
			upstreamEvents = s.up.events
		}
		select {
		case <-ctx.Done():
			s.finish(ctx, outcomeGone, "")
			return
		case <-idle.C:
			s.finish(ctx, outcomeGone, "")
			return
		case frame, ok := <-frames:
			if !ok {
				s.finish(ctx, outcomeGone, "")
				return
			}
			idle.Reset(s.cfg.IdleTimeout)
			s.onClient(ctx, frame)
		case event, ok := <-upstreamEvents:
			s.onUpstream(ctx, event, ok)
		case <-s.final.C:
			s.finish(ctx, outcomeTimeout, codeTimeout)
		}
	}
}

// readClient forwards the desktop's frames until it hangs up. A frame that is not JSON is dropped:
// the connection stays usable, and nothing in it could have been acted on anyway.
func (s *session) readClient(ctx context.Context) <-chan clientFrame {
	frames := make(chan clientFrame, 16)
	go func() {
		defer close(frames)
		for {
			_, data, err := s.client.Read(ctx)
			if err != nil {
				return
			}
			var frame clientFrame
			if json.Unmarshal(data, &frame) != nil {
				continue
			}
			select {
			case frames <- frame:
			case <-ctx.Done():
				return
			}
		}
	}()
	return frames
}

func (s *session) onClient(ctx context.Context, frame clientFrame) {
	switch frame.Type {
	case frameTakeStart:
		s.start(ctx, frame.Take)
	case frameTakeAudio:
		s.audio(ctx, frame.Data)
	case frameTakeEnd:
		s.release(ctx)
	case frameTakeCancel:
		s.finish(ctx, outcomeCancel, "")
	}
}

func (s *session) start(ctx context.Context, id string) {
	if id == "" || len(id) > maxTakeIDBytes {
		s.send(ctx, serverFrame{Type: frameError, Code: codeProtocol})
		return
	}
	// A take the desktop abandoned without saying so must not leak its audio into this one.
	s.finish(ctx, outcomeCancel, "")
	if !s.admitAccounting(ctx, id) {
		return
	}
	s.take = &take{id: id, accounting: s.cfg.Recorder != nil}
	s.warm(ctx)
	s.sendUp(ctx, activityFrame("activityStart"), false)
}

func (s *session) audio(ctx context.Context, data string) {
	t := s.take
	if t == nil || t.finishing {
		return // late audio of a take that already ended or was cancelled
	}
	size, ok := audioBytes(data)
	if !ok {
		s.finish(ctx, outcomeInvalid, codeProtocol)
		return
	}
	if t.audioBytes+size > int(s.cfg.MaxTake.Seconds())*bytesPerSecond {
		s.finish(ctx, outcomeTooLong, codeTooLong)
		return
	}
	t.audioBytes += size
	s.sendUp(ctx, audioFrame(data), false)
}

func (s *session) release(ctx context.Context) {
	t := s.take
	if t == nil || t.finishing {
		return
	}
	t.finishing = true
	t.releasedAt = time.Now()
	s.sendUp(ctx, activityFrame("activityEnd"), true)
}

// sendUp writes to Google, or holds the frame until Google is ready.
func (s *session) sendUp(ctx context.Context, data []byte, release bool) {
	if !s.ready {
		s.pending = append(s.pending, queued{data: data, release: release})
		return
	}
	if err := s.up.write(ctx, data); err != nil {
		s.upstreamLost(ctx)
		return
	}
	if release {
		s.final.Reset(s.cfg.FinalTimeout)
	}
}

func (s *session) onUpstream(ctx context.Context, event upstreamEvent, open bool) {
	switch {
	case !open || event.err != nil:
		s.upstreamLost(ctx)
	case event.ready:
		s.ready = true
		pending := s.pending
		s.pending = nil
		for _, frame := range pending {
			if s.up == nil || !s.ready {
				return
			}
			s.sendUp(ctx, frame.data, frame.release)
		}
	case event.msg != nil:
		s.onMessage(ctx, event.msg)
	}
}

// onMessage collects the final text of the take being finished. Anything before the key is
// released, such as interim text, is ignored.
func (s *session) onMessage(ctx context.Context, msg *upstreamMessage) {
	t, content := s.take, msg.ServerContent
	if t == nil || !t.finishing || content == nil {
		return
	}
	if text := content.InputTranscription; text != nil {
		t.text.WriteString(text.Text)
	}
	if content.GenerationComplete {
		s.finish(ctx, "", "")
	}
}

// upstreamLost handles Google going away. The next take dials a fresh connection; redialing here
// would turn a provider outage into a reconnect storm.
func (s *session) upstreamLost(ctx context.Context) {
	if s.take != nil {
		s.finish(ctx, outcomeUpstream, codeUpstream)
	}
	s.dropUpstream()
}

func (s *session) warm(ctx context.Context) {
	if s.up != nil {
		return
	}
	s.up, s.ready, s.pending = dialUpstream(ctx, s.cfg, s.lang), false, nil
}

func (s *session) dropUpstream() {
	if s.up != nil {
		s.up.cancel()
	}
	s.up, s.ready, s.pending = nil, false, nil
}

// finish ends the current take, if any. outcome "" means Google finished it: the transcript is
// delivered, or the take is counted empty when nothing was heard. A take that did not end well
// leaves Google mid-turn, so its connection is replaced rather than reused.
func (s *session) finish(ctx context.Context, outcome, code string) {
	t := s.take
	if t == nil {
		return
	}
	s.take = nil
	s.final.Stop()
	text := strings.TrimSpace(t.text.String())
	completed := outcome == ""
	if completed {
		outcome = outcomeOK
		if text == "" {
			outcome = outcomeEmpty
		}
		s.cfg.Metrics.Observe(metrics.APIDictationFinalizeSeconds, time.Since(t.releasedAt).Seconds(), nil)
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
