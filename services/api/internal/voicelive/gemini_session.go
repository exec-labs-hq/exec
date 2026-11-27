package voicelive

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const (
	writeTimeout    = 5 * time.Second
	maxQueued       = 8
	maxAppendBytes  = 4 << 10
	maxResumes      = 3
	maxPendingBytes = 1 << 20
	maxPendingChunk = 512
	maxHandleBytes  = 4 << 10
	maxBackground   = 8
	narrationPrefix = "Say the following update to the user aloud, word for word, in your own voice. Add nothing and do not answer it: "
	contextPrefix   = "Background context for you only. Never read it out or mention it: "
	statusPrefix    = "Work is still in progress. In one short, natural sentence in your own voice, tell the user what is being done right now, based on this note. Do not answer anything else, do not call any functions, do not repeat yourself, and do not say it is finished: "
)

// geminiSession is one relayed Gemini Live session. The up and down goroutines share its state
// under mu; a locked section may write to the sockets, always with a timeout.
type geminiSession struct {
	cfg    Config
	client *websocket.Conn
	start  geminiStart

	mu            sync.Mutex
	up            *websocket.Conn
	images        int       // drawn-on pictures sent upstream in this session
	imageAt       time.Time // when the last one was sent
	ready         bool      // setupComplete seen on the current upstream connection
	started       bool      // session.started already sent to the client
	muted         bool
	generating    bool
	interrupted   bool  // cancelled generation still owes its turnComplete boundary
	inputBytes    int64 // accepted input PCM
	outputBytes   int64
	queue         []narration      // commentary waiting for a generation boundary
	unstarted     *unstartedResult // one dispatched result, retained until its first PCM or completion
	status        string           // the newest progress note worth saying, if nothing else is waiting; never queued
	background    []string         // thinking and instructions, delivered with the next narration
	tools         *geminiTools
	in, out       roleClock
	handle        string
	resumable     bool
	resumes       int
	closeSent     bool
	fatalCh       chan string  // first fatal reason; ends the session
	pending       []pendingPCM // input audio accepted before the upstream is ready, in order
	pendingSize   int
	awaiting      bool // a non-silent tool answer was sent; the voice has not spoken it yet
	awaitTimer    *time.Timer
	base          context.Context
	retired       []retiredCall // calls dropped by a resume, owed a failure answer
	userPending   bool          // a validated user turn the model has not begun to answer
	userSpeaking  bool          // the client reports voiced speech in progress
	userTurn      int           // generation of that turn, so a stale timer cannot release a newer one
	clientTurn    int           // latest floor claim supported by client speech, not a late provider transcript
	responseTurn  int           // floor generation being answered by the current model output
	speechTurn    int           // turn generation recorded when userSpeechStarted began
	userTimer     *time.Timer
	drainBy       time.Time // planned rotation deadline after a goAway; zero when none
	audioSince    bool      // input audio accepted since the last end of input
	answerDueAt   time.Time // when the person last finished speaking and no audio has answered yet
	answerDueTurn int       // userTurn for which answerDueAt was armed
}

// pendingPCM is one ordered item of held input: an audio chunk, or an audioStreamEnd boundary.
type pendingPCM struct {
	data string
	n    int
	end  bool
}

// retiredCall is a call dropped by a resume. result is the answer the desktop had already produced,
// or nil when the call never reported back (outcome unknown).
type retiredCall struct {
	id, name string
	result   any
}

func marshal(v any) []byte {
	data, _ := json.Marshal(v)
	return data
}

func (r *Relay) serveGemini(ctx context.Context, client *websocket.Conn, userID string, started time.Time) {
	s, openReason := r.openGemini(ctx, client)
	if openReason != "" {
		r.cfg.Logger.WarnContext(ctx, "voice live open failed", "provider", ProviderGemini, "reason", openReason)
		r.recordEnd("open_failed")
		return
	}
	r.cfg.Logger.InfoContext(ctx, "voice live started", "provider", ProviderGemini)
	var lastClient atomic.Int64
	lastClient.Store(time.Now().UnixNano())
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.base = ctx
	defer s.stopAwait()
	reason := make(chan string, 3)
	var wg sync.WaitGroup
	for _, run := range []func() string{
		func() string { return s.readClient(ctx, &lastClient) },
		func() string { return s.readUpstream(ctx) },
		func() string { return r.idle(ctx, &lastClient) },
	} {
		wg.Add(1)
		go func() { defer wg.Done(); reason <- run() }()
	}
	var ended string
	select {
	case ended = <-reason:
	case ended = <-s.fatalCh:
		s.sendError(context.WithoutCancel(ctx), ended)
	}
	s.sendClosed(context.WithoutCancel(ctx), ended)
	cancel()
	_ = client.Close(websocket.StatusNormalClosure, "")
	s.mu.Lock()
	if s.up != nil {
		_ = s.up.CloseNow()
	}
	seconds := s.inputBytes / (sampleRate * 2)
	s.mu.Unlock()
	wg.Wait()
	r.recordSession(ended, started)
	r.cfg.Logger.InfoContext(context.WithoutCancel(ctx), "voice live ended", "provider", ProviderGemini, "reason", ended,
		"wall_seconds", int(time.Since(started).Seconds()), "voice_seconds", seconds)
}

func (r *Relay) openGemini(ctx context.Context, client *websocket.Conn) (*geminiSession, string) {
	startCtx, stop := context.WithTimeout(ctx, startTimeout)
	defer stop()
	_, raw, err := client.Read(startCtx)
	if err != nil {
		return nil, "client_read_failed"
	}
	start, err := sanitizeGeminiStart(raw, r.cfg)
	if err != nil {
		reject(ctx, client, "invalid_start", err.Error())
		return nil, "invalid_start"
	}
	setup, err := start.frame("")
	if err == nil {
		var conn *websocket.Conn
		if conn, err = dialGemini(startCtx, r.cfg, setup); err == nil {
			return &geminiSession{cfg: r.cfg, client: client, start: start, up: conn,
				tools: newGeminiTools(start.toolNames), fatalCh: make(chan string, 1)}, ""
		}
	}
	reject(ctx, client, "live_unavailable", "Voice is temporarily unavailable.")
	return nil, "upstream_open_failed"
}

// toClient writes frames to the desktop in order. It reports false when the client is gone.
func (s *geminiSession) toClient(ctx context.Context, frames ...[]byte) bool {
	for _, frame := range frames {
		wctx, stop := context.WithTimeout(ctx, writeTimeout)
		err := s.client.Write(wctx, websocket.MessageText, frame)
		stop()
		if err != nil {
			return false
		}
	}
	return true
}

// fatal ends the session with a visible error. Only the first reason is kept. Safe under mu.
func (s *geminiSession) fatal(code string) {
	select {
	case s.fatalCh <- code:
	default:
	}
}

func (s *geminiSession) sendError(ctx context.Context, code string) {
	wctx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	s.toClient(wctx, marshal(map[string]any{"type": "error", "error": map[string]any{
		"code": code, "message": "The voice connection ended unexpectedly."}}))
}

// sendUp writes one message upstream. Caller holds mu. False when not ready; a failed write
// also ends the session, so no caller may carry on as if the message was delivered.
func (s *geminiSession) sendUp(ctx context.Context, v any) bool {
	if !s.ready || s.up == nil {
		return false
	}
	wctx, stop := context.WithTimeout(ctx, writeTimeout)
	defer stop()
	if s.up.Write(wctx, websocket.MessageText, marshal(v)) != nil {
		s.fatal("upstream_write_failed")
		return false
	}
	return true
}

func audioMessage(data string) map[string]any {
	return map[string]any{"realtimeInput": map[string]any{
		"audio": map[string]any{"mimeType": geminiInputMime, "data": data}}}
}

// flushPending sends what was held while the upstream was not ready, in order, then answers the
// calls a resume retired. Caller holds mu.
func (s *geminiSession) flushPending(ctx context.Context) {
	for _, item := range s.pending {
		if item.end {
			if !s.sendUp(ctx, map[string]any{"realtimeInput": map[string]any{"audioStreamEnd": true}}) {
				return
			}
			continue
		}
		if !s.sendUp(ctx, audioMessage(item.data)) {
			return
		}
		s.inputBytes += int64(item.n)
	}
	s.pending, s.pendingSize = nil, 0
	if len(s.retired) > 0 {
		answers := make([]map[string]any, 0, len(s.retired))
		for _, call := range s.retired {
			output := call.result
			if output == nil {
				output = map[string]any{"error": unknownOutcome}
			}
			answers = append(answers, response(call.id, call.name, output))
		}
		s.retired = nil
		s.sendToolResponses(ctx, answers)
	}
}

func (s *geminiSession) sendToolResponses(ctx context.Context, answers []map[string]any) {
	if len(answers) == 0 || !s.sendUp(ctx, map[string]any{"toolResponse": map[string]any{"functionResponses": answers}}) {
		return
	}
	for _, a := range answers {
		if a["scheduling"] != "SILENT" {
			s.awaitResult()
			return
		}
	}
}

// sendClosed tells the desktop the session is over, once, with the accepted input audio time.
func (s *geminiSession) sendClosed(ctx context.Context, reason string) {
	s.mu.Lock()
	if s.closeSent {
		s.mu.Unlock()
		return
	}
	s.closeSent = true
	seconds := float64(s.inputBytes) / (sampleRate * 2)
	s.mu.Unlock()
	wctx, stop := context.WithTimeout(ctx, 2*time.Second)
	defer stop()
	s.toClient(wctx, marshal(map[string]any{"type": "session.closed", "reason": reason, "usage": map[string]any{"seconds": seconds}}))
}
