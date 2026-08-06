// Package usage provides user-scoped queries over the append-only inference ledger.
package usage

import (
	"context"
	"errors"
	"time"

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
	TotalCostUSD      string `json:"totalCostUsd"`
	CreatedAt         int64  `json:"createdAt"`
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
		createdAt := time.UnixMilli(event.CreatedAt).UTC()
		_, err = tx.Exec(ctx, `INSERT INTO inference_requests(
			id,request_id,user_id,capability,path,provider,model_requested,model_resolved,status,
			cost_status,input_tokens,output_tokens,cached_read_tokens,audio_input_tokens,
			audio_output_tokens,total_tokens,audio_input_ms,audio_output_ms,total_cost_usd,created_at
		) VALUES($1,$2,$3,'realtime','direct',$4,$5,$6,'ok','unavailable',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
		ON CONFLICT(request_id) DO NOTHING`,
			uuid.New(), event.RequestID, userID, event.Provider, event.ModelRequested,
			event.ModelResolved, event.InputTokens, event.OutputTokens, event.CachedReadTokens,
			event.AudioInputTokens, event.AudioOutputTokens, event.TotalTokens,
			event.AudioInputMS, event.AudioOutputMS, event.TotalCostUSD, createdAt)
		if err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (r *Repository) Summary(ctx context.Context, userID string, from, to time.Time, groupBy string, threadID *uuid.UUID) (Summary, error) {
	if !to.After(from) || to.Sub(from) > 366*24*time.Hour {
		return Summary{}, errors.New("invalid usage range")
	}
	out := Summary{From: from, To: to, GroupBy: groupBy, ThreadID: threadID, Groups: []Group{}}
	row := r.pool.QueryRow(ctx, `SELECT count(*),COALESCE(sum(input_tokens),0),COALESCE(sum(output_tokens),0),COALESCE(sum(reasoning_tokens),0),COALESCE(sum(cached_read_tokens),0),COALESCE(sum(cached_write_tokens),0),COALESCE(sum(total_tokens),0),COALESCE(sum(audio_input_ms),0),COALESCE(sum(audio_output_ms),0),COALESCE(sum(total_cost_usd),0)::text,count(*) FILTER (WHERE cost_status='pending') FROM inference_requests WHERE user_id=$1 AND created_at >= $2 AND created_at < $3 AND ($4::uuid IS NULL OR thread_id=$4)`, userID, from, to, threadID)
	if err := scanTotals(row, &out.Totals); err != nil {
		return Summary{}, err
	}
	expr, ok := groupExpression(groupBy)
	if !ok {
		return Summary{}, errors.New("invalid group_by")
	}
	if expr == "" {
		return out, nil
	}
	rows, err := r.pool.Query(ctx, `SELECT `+expr+` AS key,count(*),COALESCE(sum(input_tokens),0),COALESCE(sum(output_tokens),0),COALESCE(sum(reasoning_tokens),0),COALESCE(sum(cached_read_tokens),0),COALESCE(sum(cached_write_tokens),0),COALESCE(sum(total_tokens),0),COALESCE(sum(audio_input_ms),0),COALESCE(sum(audio_output_ms),0),COALESCE(sum(total_cost_usd),0)::text,count(*) FILTER (WHERE cost_status='pending') FROM inference_requests WHERE user_id=$1 AND created_at >= $2 AND created_at < $3 AND ($4::uuid IS NULL OR thread_id=$4) GROUP BY key ORDER BY key`, userID, from, to, threadID)
	if err != nil {
		return Summary{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var g Group
		if err := rows.Scan(&g.Key, &g.Requests, &g.InputTokens, &g.OutputTokens, &g.ReasoningTokens, &g.CachedReadTokens, &g.CachedWriteTokens, &g.TotalTokens, &g.AudioInputMS, &g.AudioOutputMS, &g.TotalCostUSD, &g.PendingCostRequests); err != nil {
			return Summary{}, err
		}
		out.Groups = append(out.Groups, g)
	}
	return out, rows.Err()
}

type rowScanner interface{ Scan(...any) error }

func scanTotals(row rowScanner, t *Totals) error {
	return row.Scan(&t.Requests, &t.InputTokens, &t.OutputTokens, &t.ReasoningTokens, &t.CachedReadTokens, &t.CachedWriteTokens, &t.TotalTokens, &t.AudioInputMS, &t.AudioOutputMS, &t.TotalCostUSD, &t.PendingCostRequests)
}
func groupExpression(v string) (string, bool) {
	switch v {
	case "":
		return "", true
	case "day":
		return `to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD')`, true
	case "provider":
		return "provider", true
	case "model":
		return "COALESCE(NULLIF(model_resolved,''),model_requested)", true
	case "capability":
		return "capability", true
	case "thread":
		return "COALESCE(thread_id::text,'')", true
	default:
		return "", false
	}
}
