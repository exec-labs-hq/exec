package inference

import (
	"context"
	"time"
)

// Owner is who a paid call is attributed to. Every call has a user; the
// organization is a billing label taken from the verified session, never a gate.
type Owner struct {
	UserID         string
	OrganizationID string
}

func (o Owner) validate() error {
	if o.UserID == "" {
		return &Error{Kind: KindInvalidRequest, Detail: "an owner is required"}
	}
	return nil
}

// Operation is the kind of call recorded in the ledger.
type Operation string

const (
	OperationCompletion Operation = "completion"
	OperationDecision   Operation = "decision"
	OperationImage      Operation = "image"
	OperationMusic      Operation = "music"
	OperationVoice      Operation = "voice"
	OperationSFX        Operation = "sfx"
	OperationTranscribe Operation = "transcribe"
)

// MaxCallDuration bounds every provider call the Gateway makes, for HTTP and
// in-process callers alike. An entry still pending well past it was orphaned
// (the process died mid-call), which is how the ledger tells a call in flight
// from a lost one.
const MaxCallDuration = 15 * time.Minute

// Limits bound what one user can start through the Gateway. The ledger enforces
// them atomically with writing the entry, so they hold across every server
// instance. A zero field means no limit.
type Limits struct {
	// MaxConcurrent is how many calls one user may have in flight.
	MaxConcurrent int
	// MaxPerMinute is how many calls one user may start in any rolling minute.
	MaxPerMinute int
	// DailyBudgetUSD is the provider-reported spend, as a decimal string, one
	// user may reach in any rolling 24 hours before further calls are refused.
	DailyBudgetUSD string
}

// Ledger is the durable metering record. Its invariant: every provider call
// leaves exactly one request entry, whatever happens.
//
// Begin runs before the provider is called and enforces the entry's Limits. It
// returns *Error with KindRateLimited or KindQuotaExceeded when a limit refuses
// the call; any other failure means the ledger is unavailable. Either way the
// call must not happen, because a paid call without a record is unbillable.
//
// Finish settles the entry once, together with its usage. It must settle even
// when optional details are malformed, dropping those details; only a ledger
// that cannot be written leaves an entry pending, visible rather than lost.
type Ledger interface {
	Begin(ctx context.Context, entry LedgerEntry) error
	Finish(ctx context.Context, id string, outcome Outcome) error
}

// LedgerEntry is what is known before the provider is called.
type LedgerEntry struct {
	ID             string
	Owner          Owner
	Operation      Operation
	Provider       string
	ModelRequested string
	StartedAt      time.Time
	Limits         Limits
	// EstimatedCostUSD is admission exposure, never an actual provider charge.
	EstimatedCostUSD string
}

// OutcomeStatus is how a provider call ended.
type OutcomeStatus string

const (
	OutcomeOK       OutcomeStatus = "ok"
	OutcomePartial  OutcomeStatus = "partial"
	OutcomeError    OutcomeStatus = "error"
	OutcomeCanceled OutcomeStatus = "canceled"
)

// CostState is what is known about the charge for a call.
type CostState string

const (
	// CostReported: Usage.Cost is the provider's own figure.
	CostReported CostState = "reported"
	// CostNone: the provider refused the call before running it, so nothing
	// was consumed or charged.
	CostNone CostState = "none"
	// CostUnknown: a charge may exist but its amount is unknown, for example
	// a stream cut off before the provider sent usage.
	CostUnknown CostState = "unknown"
)

// Outcome settles a ledger entry.
type Outcome struct {
	Status            OutcomeStatus
	Cost              CostState
	ProviderRequestID string
	ModelResolved     string
	Usage             Usage
	// ErrorCode is the failure Kind; empty on success.
	ErrorCode string
	Duration  time.Duration
}
