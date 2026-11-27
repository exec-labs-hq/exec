package inference

import (
	"strconv"
	"strings"

	"github.com/exec/api/internal/metrics"
)

// Metric labels are closed sets in the catalog, so each value is mapped from a
// gateway value here, in one place, rather than passed through from a caller.

// providerLabel names the providers the catalog knows; any other is "other".
func providerLabel(provider string) string {
	if provider == "openrouter" {
		return "openrouter"
	}
	return "other"
}

// modelLabel is the model the caller asked for. The policy has already limited
// it to an alias or an allowlisted reference, so it is bounded.
func modelLabel(requested string) string {
	if requested = strings.TrimSpace(requested); requested != "" {
		return requested
	}
	return "default"
}

// tokenMeters maps provider meter names to the catalog's meter label.
var tokenMeters = map[string]string{"input_tokens": "input", "output_tokens": "output", "reasoning_tokens": "reasoning"}

// recordSettled records one finished provider call. It runs once per call, from
// the same place that settles the ledger, so the two cannot disagree on a count.
func (g *Gateway) recordSettled(entry LedgerEntry, outcome Outcome) {
	operation := string(entry.Operation)
	g.metrics.Inc(metrics.APIInferenceCallsTotal, metrics.Labels{
		"operation": operation, "provider": providerLabel(entry.Provider),
		"status": string(outcome.Status), "cost_state": string(outcome.Cost),
	})
	g.metrics.Observe(metrics.APIInferenceDurationSeconds, outcome.Duration.Seconds(),
		metrics.Labels{"operation": operation, "status": string(outcome.Status)})
	model := modelLabel(entry.ModelRequested)
	for _, meter := range outcome.Usage.Meters {
		if label, ok := tokenMeters[meter.Name]; ok && meter.Quantity > 0 {
			g.metrics.Add(metrics.APIInferenceTokensTotal, float64(meter.Quantity), metrics.Labels{"model": model, "meter": label})
		}
	}
	// Only a provider-reported figure is spend; an unknown cost is never priced.
	if outcome.Cost != CostReported {
		return
	}
	if usd, err := strconv.ParseFloat(outcome.Usage.Cost, 64); err == nil && usd > 0 {
		g.metrics.Add(metrics.APIInferenceCostUSDTotal, usd, metrics.Labels{"operation": operation, "model": model})
	}
}

// recordRefusal counts a call stopped before any provider was reached.
func (g *Gateway) recordRefusal(reason string) {
	g.metrics.Inc(metrics.APIInferenceRefusalsTotal, metrics.Labels{"reason": reason})
}

// refusalReason maps a refusal to its catalog label.
func refusalReason(kind Kind) string {
	switch kind {
	case KindRateLimited:
		return "rate_limited"
	case KindQuotaExceeded:
		return "quota_exceeded"
	case KindCanceled:
		return "stopping"
	default:
		return "metering_unavailable"
	}
}

// recordClaim counts a keyed retry that bought nothing: a replay or a refused claim.
func (g *Gateway) recordClaim(state ClaimState) {
	outcome := map[ClaimState]string{
		ClaimReplay: "replayed", ClaimInProgress: "in_progress",
		ClaimMismatch: "key_reuse", ClaimOutcomeUnknown: "outcome_unknown",
	}[state]
	if outcome != "" {
		g.metrics.Inc(metrics.APIInferenceIdempotencyTotal, metrics.Labels{"outcome": outcome})
	}
}

// claimRefusal is the error for a keyed call that must not run again.
func claimRefusal(state ClaimState) *Error {
	switch state {
	case ClaimInProgress:
		return &Error{Kind: KindIdempotencyInProgress, RetryAfter: inProgressRetryAfter}
	case ClaimMismatch:
		return &Error{Kind: KindIdempotencyMismatch}
	default:
		return &Error{Kind: KindIdempotencyOutcomeUnknown}
	}
}
