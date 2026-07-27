package recorder

import (
	"io"
	"log/slog"
	"testing"

	"github.com/exec/api/internal/inference"
)

func TestRecordDropsInsteadOfBlockingWhenFull(t *testing.T) {
	r := &Recorder{queue: make(chan inference.UsageRecord, 1), logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	r.Record(inference.UsageRecord{RequestID: "one"})
	r.Record(inference.UsageRecord{RequestID: "two"})
	if r.Dropped() != 1 {
		t.Fatalf("dropped=%d want=1", r.Dropped())
	}
}
