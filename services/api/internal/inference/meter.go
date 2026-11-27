package inference

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// ledgerTimeout bounds each ledger write so a slow database cannot hold a
// request or a stream hostage.
const ledgerTimeout = 5 * time.Second

// meter owns the ledger entry and the lifetime of one provider call. It is
// created before the call and settled exactly once, whichever way the call ends.
type meter struct {
	gateway *Gateway
	// ctx is the call's context: the caller's, bounded by MaxCallDuration and
	// canceled when the Gateway stops.
	ctx     context.Context
	release func()
	entry   LedgerEntry
	once    sync.Once
}

// begin writes the pending entry. On failure the caller must not call the
// provider: an unrecorded paid call is exactly what the ledger exists to prevent.
func (g *Gateway) begin(ctx context.Context, owner Owner, operation Operation, ref ModelRef, requested string) (*meter, error) {
	return g.beginEstimated(ctx, owner, operation, ref, requested, "")
}

func (g *Gateway) beginEstimated(ctx context.Context, owner Owner, operation Operation, ref ModelRef, requested, estimate string) (*meter, error) {
	if g.stopping.Err() != nil {
		g.recordRefusal(refusalReason(KindCanceled))
		return nil, &Error{Kind: KindCanceled, Provider: ref.Provider, Err: errStopping}
	}
	entry := LedgerEntry{
		ID: uuid.NewString(), Owner: owner, Operation: operation, Provider: ref.Provider,
		ModelRequested: strings.TrimSpace(requested), StartedAt: g.now(), Limits: g.limits, EstimatedCostUSD: estimate,
	}
	beginCtx, cancel := context.WithTimeout(ctx, ledgerTimeout)
	err := g.ledger.Begin(beginCtx, entry)
	cancel()
	if err != nil {
		var refused *Error
		if errors.As(err, &refused) && (refused.Kind == KindRateLimited || refused.Kind == KindQuotaExceeded) {
			g.recordRefusal(refusalReason(refused.Kind))
			return nil, refused
		}
		g.recordRefusal(refusalReason(KindMeteringUnavailable))
		g.logger.ErrorContext(ctx, "inference call refused: usage ledger unavailable",
			"provider", ref.Provider, "operation", string(operation), "error", err)
		return nil, &Error{Kind: KindMeteringUnavailable, Provider: ref.Provider, Err: err}
	}
	callCtx, cancelCall := context.WithTimeout(ctx, MaxCallDuration)
	unregister := context.AfterFunc(g.stopping, cancelCall)
	return &meter{
		gateway: g, ctx: callCtx, entry: entry,
		release: func() { unregister(); cancelCall() },
	}, nil
}

var errStopping = errors.New("inference gateway is stopping")

// succeed settles a completed call. Without a reported cost the amount is
// unknown: the provider charged something we could not see.
func (m *meter) succeed(providerRequestID, modelResolved string, usage Usage) {
	cost := CostUnknown
	if imageUSD.MatchString(usage.Cost) {
		cost = CostReported
	}
	m.finish(Outcome{
		Status: OutcomeOK, Cost: cost, ProviderRequestID: providerRequestID,
		ModelResolved: modelResolved, Usage: usage,
	})
}

// fail settles a failed call. accepted reports whether the provider had
// accepted the call (for example a stream that opened), because from then on
// the model may have run and a charge may exist, whatever error follows.
func (m *meter) fail(err *Error, providerRequestID, modelResolved string, accepted bool) {
	status := OutcomeError
	if err.Kind == KindCanceled {
		status = OutcomeCanceled
	}
	cost := CostUnknown
	if !accepted && (refusedBeforeRunning(err.Status) || (err.Status == 0 && err.Kind.provablyNotPurchased())) {
		cost = CostNone
	}
	m.finish(Outcome{
		Status: status, Cost: cost, ProviderRequestID: providerRequestID,
		ModelResolved: modelResolved, ErrorCode: string(err.Kind),
	})
}

// refusedBeforeRunning reports HTTP statuses where the provider rejected the
// request itself, so no model ran. 408 is excluded: a timed-out request may
// have run. Every other failure (5xx, timeouts, network, cancellation) may
// have been charged, and is recorded as unknown, never guessed as free.
func refusedBeforeRunning(status int) bool {
	return status >= 400 && status < 500 && status != 408
}

// finish writes the outcome once. The write detaches from the call's context
// so a client disconnecting cannot erase usage. A failed write is logged with
// everything it would have recorded, and is never returned, because the caller
// may already hold a paid answer.
func (m *meter) finish(outcome Outcome) {
	m.once.Do(func() {
		outcome.Duration = m.gateway.now().Sub(m.entry.StartedAt)
		m.gateway.recordSettled(m.entry, outcome)
		ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), ledgerTimeout)
		defer cancel()
		if err := m.gateway.ledger.Finish(ctx, m.entry.ID, outcome); err != nil {
			m.gateway.logger.ErrorContext(ctx, "inference usage left pending: ledger finish failed",
				"entry_id", m.entry.ID, "user_id", m.entry.Owner.UserID, "provider", m.entry.Provider,
				"operation", string(m.entry.Operation), "model_requested", m.entry.ModelRequested,
				"model_resolved", outcome.ModelResolved, "status", string(outcome.Status),
				"error_code", outcome.ErrorCode, "cost_state", string(outcome.Cost), "cost_usd", outcome.Usage.Cost,
				"meters", meterSummary(outcome.Usage.Meters), "provider_request_id", outcome.ProviderRequestID,
				"duration_ms", outcome.Duration.Milliseconds(), "error", err)
		}
	})
}

// meterSummary renders meters as "input_tokens=10 output_tokens=5" for logs.
func meterSummary(meters []Meter) string {
	parts := make([]string, len(meters))
	for i, meter := range meters {
		parts[i] = meter.Name + "=" + strconv.FormatInt(meter.Quantity, 10)
	}
	return strings.Join(parts, " ")
}
