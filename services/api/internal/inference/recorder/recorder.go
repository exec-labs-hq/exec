package recorder

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/exec/api/internal/inference"
)

const (
	reconcileInterval    = 2 * time.Second
	reconcileBatchSize   = 100
	costUnavailableAfter = 10 * time.Minute
)

type Recorder struct {
	pool          *pgxpool.Pool
	bifrost       *inference.Client
	logger        *slog.Logger
	queue         chan inference.UsageRecord
	reconcileNow  chan struct{}
	stopReconcile chan struct{}
	writers       sync.WaitGroup
	reconciler    sync.WaitGroup
	dropped       atomic.Uint64
}

func New(pool *pgxpool.Pool, bifrost *inference.Client, logger *slog.Logger, capacity, workers int) *Recorder {
	if capacity <= 0 {
		capacity = 1024
	}
	if workers <= 0 {
		workers = 2
	}
	if logger == nil {
		logger = slog.Default()
	}
	r := &Recorder{pool: pool, bifrost: bifrost, logger: logger, queue: make(chan inference.UsageRecord, capacity), reconcileNow: make(chan struct{}, 1), stopReconcile: make(chan struct{})}
	for i := 0; i < workers; i++ {
		r.writers.Add(1)
		go r.writeWorker()
	}
	r.reconciler.Add(1)
	go r.reconcileWorker()
	return r
}
func (r *Recorder) Record(v inference.UsageRecord) {
	select {
	case r.queue <- v:
	default:
		r.dropped.Add(1)
		r.logger.Warn("inference usage record dropped", "request_id", v.RequestID, "capability", v.Capability)
	}
}
func (r *Recorder) Dropped() uint64 { return r.dropped.Load() }
func (r *Recorder) Close(ctx context.Context) error {
	close(r.queue)
	done := make(chan struct{})
	go func() { r.writers.Wait(); close(r.stopReconcile); r.reconciler.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
func (r *Recorder) writeWorker() {
	defer r.writers.Done()
	for v := range r.queue {
		if err := r.insert(context.Background(), v); err != nil {
			r.dropped.Add(1)
			r.logger.Error("inference usage insert failed", "request_id", v.RequestID, "error", err)
			continue
		}
		if v.Path == "bifrost" && v.CostStatus == "pending" {
			select {
			case r.reconcileNow <- struct{}{}:
			default:
			}
		}
	}
}
func (r *Recorder) reconcileWorker() {
	defer r.reconciler.Done()
	ticker := time.NewTicker(reconcileInterval)
	defer ticker.Stop()
	for {
		select {
		case <-r.reconcileNow:
			r.reconcilePending()
		case <-ticker.C:
			r.reconcilePending()
		case <-r.stopReconcile:
			r.reconcilePending()
			return
		}
	}
}

func (r *Recorder) reconcilePending() {
	if r.bifrost == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	rows, err := r.pool.Query(ctx, `SELECT request_id,COALESCE(NULLIF(bifrost_request_id,''),request_id),created_at FROM inference_requests WHERE path='bifrost' AND cost_status='pending' ORDER BY created_at LIMIT $1`, reconcileBatchSize)
	if err != nil {
		r.logger.Error("pending inference cost query failed", "error", err)
		return
	}
	type pending struct {
		requestID, logID string
		createdAt        time.Time
	}
	items := make([]pending, 0, reconcileBatchSize)
	for rows.Next() {
		var item pending
		if err := rows.Scan(&item.requestID, &item.logID, &item.createdAt); err != nil {
			rows.Close()
			r.logger.Error("pending inference cost scan failed", "error", err)
			return
		}
		items = append(items, item)
	}
	rows.Close()
	for _, item := range items {
		lookupCtx, lookupCancel := context.WithTimeout(context.Background(), 2*time.Second)
		log, lookupErr := r.bifrost.GetCostLog(lookupCtx, item.logID)
		lookupCancel()
		if lookupErr != nil {
			if errors.Is(lookupErr, inference.ErrCostLogNotReady) && time.Since(item.createdAt) >= costUnavailableAfter {
				_, _ = r.pool.Exec(context.Background(), `UPDATE inference_requests SET cost_status='unavailable' WHERE request_id=$1 AND cost_status='pending'`, item.requestID)
				r.logger.Warn("Bifrost cost unavailable after reconciliation window", "request_id", item.requestID, "bifrost_log_id", item.logID)
			} else if !errors.Is(lookupErr, inference.ErrCostLogNotReady) {
				r.logger.Warn("Bifrost cost lookup failed; leaving pending", "request_id", item.requestID, "bifrost_log_id", item.logID, "error", lookupErr)
			}
			continue
		}
		_, err = r.pool.Exec(context.Background(), `UPDATE inference_requests SET input_cost_usd=$2,output_cost_usd=$3,reasoning_cost_usd=$4,total_cost_usd=$5,cost_accuracy='provider_reported',cost_status='final',cost_reconciled_at=now(),input_tokens=GREATEST(input_tokens,$6),output_tokens=GREATEST(output_tokens,$7),total_tokens=GREATEST(total_tokens,$8),cached_read_tokens=GREATEST(cached_read_tokens,$9),reasoning_tokens=GREATEST(reasoning_tokens,$10),provider_ms=GREATEST(provider_ms,$11),provider=COALESCE(NULLIF($12,''),provider),model_resolved=COALESCE(NULLIF($13,''),model_resolved) WHERE request_id=$1 AND cost_status='pending'`, item.requestID, decimal(log.InputCostUSD), decimal(log.OutputCostUSD), decimal(log.ReasoningCostUSD), decimal(log.TotalCostUSD), log.InputTokens, log.OutputTokens, log.TotalTokens, log.CachedReadTokens, log.ReasoningTokens, log.ProviderMS, log.Provider, log.Model)
		if err != nil {
			r.logger.Error("inference cost update failed", "request_id", item.requestID, "bifrost_log_id", item.logID, "error", err)
		}
	}
}

func (r *Recorder) insert(ctx context.Context, v inference.UsageRecord) error {
	if v.PricingFeatures == nil {
		v.PricingFeatures = map[string]any{}
	}
	features, _ := json.Marshal(v.PricingFeatures)
	_, err := r.pool.Exec(ctx, insertSQL, pgx.NamedArgs{"id": v.ID, "request_id": v.RequestID, "bifrost_request_id": v.BifrostRequestID, "user_id": v.UserID, "session_id": v.SessionID, "thread_id": v.ThreadID, "capability": v.Capability, "path": v.Path, "provider": v.Provider, "model_requested": v.ModelRequested, "model_resolved": v.ModelResolved, "status": v.Status, "error_code": v.ErrorCode, "cost_source": v.CostSource, "cost_accuracy": value(v.CostAccuracy, "unknown"), "cost_status": value(v.CostStatus, "final"), "pricing_profile": v.PricingProfile, "pricing_version": v.PricingVersion, "pricing_effective_at": v.PricingEffectiveAt, "billing_unit": v.BillingUnit, "billable_quantity": decimal(v.BillableQuantity), "unit_rate_usd": decimal(v.UnitRateUSD), "pricing_features": string(features), "input_tokens": v.InputTokens, "output_tokens": v.OutputTokens, "reasoning_tokens": v.ReasoningTokens, "cached_read_tokens": v.CachedReadTokens, "cached_write_tokens": v.CachedWriteTokens, "total_tokens": v.TotalTokens, "input_cost_usd": decimal(v.InputCostUSD), "output_cost_usd": decimal(v.OutputCostUSD), "reasoning_cost_usd": decimal(v.ReasoningCostUSD), "total_cost_usd": decimal(v.TotalCostUSD), "audio_input_ms": v.AudioInputMS, "audio_output_ms": v.AudioOutputMS, "processed_audio_seconds": decimal(v.ProcessedAudioSeconds), "billable_audio_seconds": decimal(v.BillableAudioSeconds), "audio_channels": max(v.AudioChannels, 1), "characters": v.Characters, "provider_credits": decimal(v.ProviderCredits), "open_ms": v.OpenMS, "first_byte_ms": v.FirstByteMS, "total_ms": v.TotalMS, "provider_ms": v.ProviderMS, "bytes_in": v.BytesIn, "bytes_out": v.BytesOut, "event_count": v.EventCount, "created_at": v.CreatedAt})
	return err
}
func decimal(v string) string {
	if v == "" {
		return "0"
	}
	return v
}
func value(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

const insertSQL = `INSERT INTO inference_requests (id,request_id,bifrost_request_id,user_id,session_id,thread_id,capability,path,provider,model_requested,model_resolved,status,error_code,cost_source,cost_accuracy,cost_status,pricing_profile,pricing_version,pricing_effective_at,billing_unit,billable_quantity,unit_rate_usd,pricing_features,input_tokens,output_tokens,reasoning_tokens,cached_read_tokens,cached_write_tokens,total_tokens,input_cost_usd,output_cost_usd,reasoning_cost_usd,total_cost_usd,audio_input_ms,audio_output_ms,processed_audio_seconds,billable_audio_seconds,audio_channels,characters,provider_credits,open_ms,first_byte_ms,total_ms,provider_ms,bytes_in,bytes_out,event_count,created_at) VALUES (@id,@request_id,@bifrost_request_id,@user_id,@session_id,@thread_id,@capability,@path,@provider,@model_requested,@model_resolved,@status,@error_code,@cost_source,@cost_accuracy,@cost_status,@pricing_profile,@pricing_version,@pricing_effective_at,@billing_unit,@billable_quantity,@unit_rate_usd,@pricing_features,@input_tokens,@output_tokens,@reasoning_tokens,@cached_read_tokens,@cached_write_tokens,@total_tokens,@input_cost_usd,@output_cost_usd,@reasoning_cost_usd,@total_cost_usd,@audio_input_ms,@audio_output_ms,@processed_audio_seconds,@billable_audio_seconds,@audio_channels,@characters,@provider_credits,@open_ms,@first_byte_ms,@total_ms,@provider_ms,@bytes_in,@bytes_out,@event_count,@created_at) ON CONFLICT (request_id) DO NOTHING`
