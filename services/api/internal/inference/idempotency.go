package inference

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"
)

// Idempotent decisions.
//
// A client may give up on a decision request while the gateway still completes
// it, and the provider still charges for it. Retrying would buy the same
// decision twice. A request that carries an idempotency key is recorded
// durably, per user, together with a digest of what was asked. The first
// attempt buys the decision and keeps its answer; any later attempt with the
// same key and the same digest is answered from that record without calling
// the provider.
//
// Only a completed answer is replayed. What a failed attempt does depends on
// whether it can have been bought:
//   - Refused before the provider did any work (validation, quota, ledger, an
//     explicit provider refusal): the claim is released and the key may be
//     tried again, because nothing was bought.
//   - Anything else (a timeout, a lost connection, an unusable answer, a
//     provider 5xx, a server that died mid-call): the provider may have accepted
//     and charged the call, so the key is kept as outcome-unknown and the
//     gateway never buys it again by itself. It answers
//     KindIdempotencyOutcomeUnknown until the record expires, and a late answer
//     from the original attempt still heals it.
const (
	// IdempotencyRetention is how long a recorded answer stays replayable.
	IdempotencyRetention = 24 * time.Hour
	// IdempotencyLease bounds how long a pending claim reads as in progress.
	// It exceeds every keyed call budget (including AudioCallBudget = 210s), so
	// retries while an audio, image, transcribe, or decision call is still
	// running stay in_progress rather than failing with outcome_unknown.
	IdempotencyLease = 5 * time.Minute

	minIdempotencyKey = 16
	maxIdempotencyKey = 128

	// idempotentDecisionBudget bounds a keyed provider call. The call outlives
	// the HTTP request on purpose (see DecideOnce), so it needs its own limit.
	idempotentDecisionBudget = time.Minute
	// settleTimeout bounds each attempt to record a keyed outcome.
	settleTimeout    = 10 * time.Second
	settleAttempts   = 3
	settleRetryDelay = 200 * time.Millisecond
	// inProgressRetryAfter is the polling hint while another attempt runs.
	inProgressRetryAfter = 2 * time.Second
)

// ClaimState is what a claim attempt found.
type ClaimState int

const (
	// ClaimAcquired: this attempt owns the key and must buy, then Complete or Release.
	ClaimAcquired ClaimState = iota + 1
	// ClaimReplay: the key already has an answer, in Claim.Response.
	ClaimReplay
	// ClaimInProgress: another attempt holds the key right now.
	ClaimInProgress
	// ClaimMismatch: the key was used for a different request.
	ClaimMismatch
	// ClaimOutcomeUnknown: an earlier attempt may have been bought and nothing
	// records how it ended. It is never acquired again before the record expires.
	ClaimOutcomeUnknown
)

// Claim is the result of IdempotencyStore.Claim.
type Claim struct {
	State ClaimState
	// Token fences the holder: only the attempt that acquired the claim may
	// complete or release it, even if the claim was taken over after a lease.
	Token string
	// Response is the recorded answer when State is ClaimReplay.
	Response []byte
}

// IdempotencyStore is the durable record behind idempotent decisions. Keys are
// scoped to the owner's user: the same key from another user is another key.
type IdempotencyStore interface {
	// Claim atomically acquires the key, or reports why it cannot. Only an
	// expired record is taken over. A pending claim older than IdempotencyLease
	// reads as ClaimOutcomeUnknown, never as free.
	Claim(ctx context.Context, owner Owner, key, digest string) (Claim, error)
	// Complete records the paid answer for replay. The holder may complete a
	// claim that is pending or outcome-unknown; it fails if the claim was lost.
	Complete(ctx context.Context, owner Owner, key, token string, response []byte) error
	// Release drops a claim after an attempt that was certainly never bought,
	// so the key can be tried again.
	Release(ctx context.Context, owner Owner, key, token string) error
	// MarkUnknown keeps the key after an attempt that may have been bought, so
	// it is not bought again automatically.
	MarkUnknown(ctx context.Context, owner Owner, key, token string) error
}

// validIdempotencyKey accepts 16-128 characters that are safe to log and store.
func validIdempotencyKey(key string) bool {
	if len(key) < minIdempotencyKey || len(key) > maxIdempotencyKey {
		return false
	}
	for _, r := range key {
		if r != '_' && r != '-' && r != '.' && r != ':' && (r < '0' || r > '9') && (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') {
			return false
		}
	}
	return true
}

// digest identifies what was asked. Go marshals maps with sorted keys, so the
// same request always has the same digest, whatever order the client sent it.
func (r DecisionRequest) digest() (string, error) {
	encoded, err := json.Marshal(r)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(append([]byte("decision/v1\n"), encoded...))
	return hex.EncodeToString(sum[:]), nil
}
