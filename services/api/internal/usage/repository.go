// Package usage provides user-scoped queries over the append-only inference ledger.
package usage

import (
	"context"
	"errors"
	"time"

	"github.com/exec/api/internal/inference"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type RealtimeEvent struct {
	RequestID         string `json:"requestId"`
	Provider          string `json:"provider"`
	ModelRequested    string `json:"modelRequested"`
	ModelResolved     string `json:"modelResolved"`
	InputTokens       int64  `json:"inputTokens"`
	OutputTokens      int64  `json:"outputTokens"`
	CachedReadTokens  int64  `json:"cachedReadTokens"`
	AudioInputTokens  int64  `json:"audioInputTokens"`
	AudioOutputTokens int64  `json:"audioOutputTokens"`
	TotalTokens       int64  `json:"totalTokens"`
	AudioInputMS      int64  `json:"audioInputMs"`
	AudioOutputMS     int64  `json:"audioOutputMs"`
	// TotalCostUSD is validated but not stored: the desktop cannot see what a
	// realtime session cost and always sends a placeholder "0".
	TotalCostUSD string `json:"totalCostUsd"`
	CreatedAt    int64  `json:"createdAt"`
}

type Totals struct {
	Requests            int64  `json:"requests"`
	InputTokens         int64  `json:"input_tokens"`
	OutputTokens        int64  `json:"output_tokens"`
	ReasoningTokens     int64  `json:"reasoning_tokens"`
	CachedReadTokens    int64  `json:"cached_read_tokens"`
	CachedWriteTokens   int64  `json:"cached_write_tokens"`
	TotalTokens         int64  `json:"total_tokens"`
	AudioInputMS        int64  `json:"audio_input_ms"`
	AudioOutputMS       int64  `json:"audio_output_ms"`
	TotalCostUSD        string `json:"total_cost_usd"`
	PendingCostRequests int64  `json:"pending_cost_requests"`
}
type Group struct {
	Key string `json:"key"`
	Totals
}
type Summary struct {
	From     time.Time  `json:"from"`
	To       time.Time  `json:"to"`
	GroupBy  string     `json:"group_by,omitempty"`
	ThreadID *uuid.UUID `json:"thread_id,omitempty"`
	Totals   Totals     `json:"totals"`
	Groups   []Group    `json:"groups"`
}
type Repository struct{ pool *pgxpool.Pool }

func NewRepository(pool *pgxpool.Pool) *Repository { return &Repository{pool: pool} }

// RecordRealtime inserts a bounded outbox batch transactionally and is
// idempotent on provider request ID, so retrying after a lost response cannot
// double-count usage.
func (r *Repository) RecordRealtime(ctx context.Context, userID string, events []RealtimeEvent) error {
	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	for _, event := range events {
		// The provider's request ID is the idempotency key: a replayed outbox
		// batch inserts nothing, so usage can never be double-counted. The
		// desktop cannot see what a realtime session cost (it reports "0" with
		// cost status "unavailable"), so the charge is recorded as unknown,
		// never as that placeholder zero.
		var requestID uuid.UUID
		err = tx.QueryRow(ctx, `
			INSERT INTO inference_requests(
				id, user_id, capability, provider, provider_request_id,
				model_requested, model_resolved, status, cost_state, completed_at, created_at
			) VALUES ($1, $2, 'realtime', $3, $4, $5, $6, 'ok', 'unknown', $7, $7)
				ON CONFLICT (user_id, provider, provider_request_id) WHERE provider_request_id IS NOT NULL DO NOTHING
			RETURNING id`,
			uuid.New(), userID, event.Provider, event.RequestID,
			event.ModelRequested, event.ModelResolved, time.UnixMilli(event.CreatedAt).UTC(),
		).Scan(&requestID)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		if err := insertMeters(ctx, tx, requestID, event.meters()); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// meters converts the desktop's realtime report into meter lines.
func (e RealtimeEvent) meters() []inference.Meter {
	var usage inference.Usage
	usage.Add(inference.MeterInputTokens, inference.UnitToken, e.InputTokens, "")
	usage.Add(inference.MeterOutputTokens, inference.UnitToken, e.OutputTokens, "")
	usage.Add(inference.MeterCachedReadTokens, inference.UnitToken, e.CachedReadTokens, "")
	usage.Add(inference.MeterInputAudioTokens, inference.UnitToken, e.AudioInputTokens, "")
	usage.Add(inference.MeterOutputAudioTokens, inference.UnitToken, e.AudioOutputTokens, "")
	usage.Add(inference.MeterInputAudioMS, inference.UnitMillisecond, e.AudioInputMS, "")
	usage.Add(inference.MeterOutputAudioMS, inference.UnitMillisecond, e.AudioOutputMS, "")
	return usage.Meters
}
