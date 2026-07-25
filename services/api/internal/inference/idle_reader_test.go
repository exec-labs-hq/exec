package inference

import (
	"context"
	"errors"
	"io"
	"sync"
	"testing"
	"time"
)

type blockingReadCloser struct {
	closed chan struct{}
	once   sync.Once
}

func (b *blockingReadCloser) Read([]byte) (int, error) {
	<-b.closed
	return 0, io.ErrClosedPipe
}
func (b *blockingReadCloser) Close() error {
	b.once.Do(func() { close(b.closed) })
	return nil
}

func TestIdleReadCloserTimesOutAndUnblocksUnderlyingRead(t *testing.T) {
	underlying := &blockingReadCloser{closed: make(chan struct{})}
	reader := &idleReadCloser{ReadCloser: underlying, timeout: 20 * time.Millisecond}
	started := time.Now()
	_, err := reader.Read(make([]byte, 8))
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("error = %v", err)
	}
	if time.Since(started) > time.Second {
		t.Fatal("idle read did not terminate promptly")
	}
	select {
	case <-underlying.closed:
	default:
		t.Fatal("underlying body was not closed")
	}
}
