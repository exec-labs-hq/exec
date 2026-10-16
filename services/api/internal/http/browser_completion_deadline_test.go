package http

import (
	"errors"
	"net"
	nethttp "net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// A real stalled connection: the peer never reads, and only a connection
// deadline (or the test's failure cleanup) releases Write.
type completionPipeWriter struct {
	conn      net.Conn
	header    nethttp.Header
	deadlines []time.Time
	err       error
}

func (w *completionPipeWriter) Header() nethttp.Header { return w.header }
func (w *completionPipeWriter) WriteHeader(int)        {}
func (w *completionPipeWriter) Flush()                 {}
func (w *completionPipeWriter) Write(body []byte) (int, error) {
	n, err := w.conn.Write(body)
	w.err = err
	return n, err
}
func (w *completionPipeWriter) SetWriteDeadline(deadline time.Time) error {
	w.deadlines = append(w.deadlines, deadline)
	return w.conn.SetWriteDeadline(deadline)
}

func TestBrowserCompletionStalledRealConnectionHasFiniteWrite(t *testing.T) {
	connection, peer := net.Pipe()
	defer connection.Close()
	defer peer.Close()
	writer := &completionPipeWriter{conn: connection, header: nethttp.Header{}}
	done := make(chan struct{})
	go func() {
		NewRouter().ServeHTTP(writer, httptest.NewRequest(nethttp.MethodGet, "/auth/continue", nil))
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(7 * time.Second):
		connection.Close()
		<-done
		t.Fatal("stalled static response did not honor its write deadline")
	}
	if len(writer.deadlines) != 2 || writer.deadlines[0].IsZero() || !writer.deadlines[1].IsZero() {
		t.Fatal("stalled writer did not install and clear its finite deadline")
	}
	var failure net.Error
	if !errors.As(writer.err, &failure) || !failure.Timeout() {
		t.Fatalf("real stalled connection returned %v instead of a deadline timeout", writer.err)
	}
}
