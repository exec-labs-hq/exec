package dictation

import (
	"time"

	"github.com/exec/api/internal/usage"
)

// ledgerProvider matches the provider the desktop records for Exec voice, so both appear together.
const ledgerProvider = "google"

// usageEvent is one take's audio as a realtime ledger line. The request id is the idempotency key.
func usageEvent(requestID string, audioBytes int) []usage.RealtimeEvent {
	return []usage.RealtimeEvent{{
		RequestID:      requestID,
		Provider:       ledgerProvider,
		ModelRequested: Model,
		ModelResolved:  Model,
		AudioInputMS:   int64(audioBytes) * 1000 / bytesPerSecond,
		TotalCostUSD:   "0",
		CreatedAt:      time.Now().UnixMilli(),
	}}
}
