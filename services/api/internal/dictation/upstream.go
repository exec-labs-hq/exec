package dictation

import (
	"context"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

const maxUpstreamBytes = 1 << 20

// upstreamEvent is what a Google connection reports to the session. err set means the connection
// is over; the events channel closes right after.
type upstreamEvent struct {
	ready bool
	msg   *upstreamMessage
	err   error
}

// upstream is one Google Transcribe Live connection, dialed in the background so the person can
// start talking before it is ready. Its reader goroutine ends with the context.
type upstream struct {
	cancel context.CancelFunc
	events chan upstreamEvent
	conn   atomic.Pointer[websocket.Conn]
	born   time.Time
	takes  int
}

func dialUpstream(parent context.Context, cfg Config, lang string) *upstream {
	ctx, cancel := context.WithCancel(parent)
	u := &upstream{cancel: cancel, events: make(chan upstreamEvent, 8), born: time.Now()}
	go u.run(ctx, cfg, lang)
	return u
}

func (u *upstream) emit(ctx context.Context, event upstreamEvent) bool {
	select {
	case u.events <- event:
		return true
	case <-ctx.Done():
		return false
	}
}

func (u *upstream) run(ctx context.Context, cfg Config, lang string) {
	defer close(u.events)
	defer u.cancel()
	// Covers the handshake and Google's setup reply; stopped once the session is ready.
	setup := time.AfterFunc(cfg.DialTimeout, u.cancel)
	defer setup.Stop()

	// The handshake response body is owned and closed by the websocket library.
	//nolint:bodyclose
	conn, _, err := websocket.Dial(ctx, cfg.UpstreamURL, &websocket.DialOptions{
		HTTPHeader: http.Header{keyHeader: {cfg.APIKey}},
	})
	if err != nil {
		u.emit(ctx, upstreamEvent{err: err})
		return
	}
	defer func() { _ = conn.CloseNow() }()
	conn.SetReadLimit(maxUpstreamBytes)
	if err := conn.Write(ctx, websocket.MessageText, setupFrame(Model, lang)); err != nil {
		u.emit(ctx, upstreamEvent{err: err})
		return
	}
	u.conn.Store(conn)
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			u.emit(ctx, upstreamEvent{err: err})
			return
		}
		var msg upstreamMessage
		if json.Unmarshal(data, &msg) != nil {
			continue
		}
		event := upstreamEvent{msg: &msg}
		if msg.Error != nil {
			event.err = errUpstreamReported
		} else if msg.SetupComplete != nil {
			setup.Stop()
			event = upstreamEvent{ready: true}
		}
		if !u.emit(ctx, event) || event.err != nil {
			return
		}
	}
}

// write sends one frame. It is only called once the session reported ready, so the connection exists.
func (u *upstream) write(ctx context.Context, data []byte) error {
	conn := u.conn.Load()
	if conn == nil {
		return errUpstreamNotReady
	}
	ctx, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	return conn.Write(ctx, websocket.MessageText, data)
}
