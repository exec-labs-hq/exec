package inference

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Kind is the provider-neutral failure class. Adapters translate every vendor
// error into exactly one Kind, so callers branch on Kind and never on a vendor
// status code or message.
type Kind string

const (
	// KindInvalidRequest: the request itself is wrong. Fixing it is the caller's job.
	KindInvalidRequest Kind = "invalid_request"
	// KindModelNotAllowed: the model is not an alias, not on the allowlist, or
	// its provider is not configured on this server.
	KindModelNotAllowed Kind = "model_not_allowed"
	// KindNotSupported: the provider exists but does not offer this operation.
	KindNotSupported Kind = "not_supported"
	// KindProviderCredentials: the provider rejected Exec's server credentials.
	KindProviderCredentials Kind = "provider_credentials"
	// KindOutOfCredits: the provider account cannot pay for the request.
	KindOutOfCredits Kind = "out_of_credits"
	// KindForbidden: the provider refused the content or the account policy.
	KindForbidden Kind = "forbidden"
	// KindModelUnavailable: the provider does not know or no longer serves the model.
	KindModelUnavailable Kind = "model_unavailable"
	KindTimeout          Kind = "timeout"
	KindTooLarge         Kind = "too_large"
	KindRateLimited      Kind = "rate_limited"
	// KindQuotaExceeded: the user reached their spending limit on this server.
	KindQuotaExceeded Kind = "quota_exceeded"
	// KindUpstreamRejected: any other 4xx the provider returned.
	KindUpstreamRejected Kind = "upstream_rejected"
	// KindUpstreamFailure: the provider failed (5xx).
	KindUpstreamFailure Kind = "upstream_failure"
	// KindUpstreamBusy: the provider is overloaded or unavailable (503, 529).
	KindUpstreamBusy Kind = "upstream_busy"
	KindNetwork      Kind = "network"
	// KindBadResponse: the provider answered with something we cannot use.
	KindBadResponse Kind = "bad_response"
	KindCanceled    Kind = "canceled"
	// KindMeteringUnavailable: the usage ledger could not record the call, so
	// the provider was deliberately not called.
	KindMeteringUnavailable Kind = "metering_unavailable"
	// KindIdempotencyInProgress: another attempt with the same idempotency key
	// is still running. Retrying shortly replays its answer.
	KindIdempotencyInProgress Kind = "idempotency_in_progress"
	// KindIdempotencyMismatch: the idempotency key was already used for a
	// different request.
	KindIdempotencyMismatch Kind = "idempotency_key_reuse"
	// KindIdempotencyOutcomeUnknown: an earlier attempt with this idempotency key
	// may have been bought, and what happened to it is not known. The gateway
	// will not buy again on its own.
	KindIdempotencyOutcomeUnknown Kind = "idempotency_outcome_unknown"
	// KindAlreadySettled: an earlier streamed paid request with this idempotency
	// key already finished and cannot be re-streamed from storage.
	KindAlreadySettled Kind = "already_settled"
	// KindInternal: a defect on our side, never a provider condition.
	KindInternal Kind = "internal"
)

// Retryable reports whether the same request may succeed if sent again later.
func (k Kind) Retryable() bool {
	switch k {
	case KindTimeout, KindRateLimited, KindUpstreamFailure, KindUpstreamBusy, KindNetwork, KindBadResponse,
		KindMeteringUnavailable, KindIdempotencyInProgress:
		return true
	default:
		return false
	}
}

// provablyNotPurchased reports whether a call that failed with this kind was
// certainly never bought: it was refused before the provider did any work (our
// own validation, policy, quota and ledger checks, or an explicit provider
// refusal, which is a 4xx). It is an allowlist on purpose. A timeout, a lost
// connection, an unusable answer or any provider 5xx, including 503 and 529
// (KindUpstreamBusy), can all happen after the provider accepted
// and charged the call, and an unrecognized kind is treated the same way.
func (k Kind) provablyNotPurchased() bool {
	switch k {
	case KindInvalidRequest, KindModelNotAllowed, KindNotSupported, KindProviderCredentials,
		KindOutOfCredits, KindForbidden, KindModelUnavailable, KindTooLarge, KindRateLimited,
		KindQuotaExceeded, KindUpstreamRejected, KindMeteringUnavailable:
		return true
	default:
		return false
	}
}

// KindForStatus classifies a provider HTTP status. It is shared by every
// adapter so the same status means the same thing regardless of vendor.
func KindForStatus(status int) Kind {
	switch status {
	case 400, 422:
		return KindInvalidRequest
	case 401:
		return KindProviderCredentials
	case 402:
		return KindOutOfCredits
	case 403:
		return KindForbidden
	case 404:
		return KindModelUnavailable
	case 408, 504, 524:
		return KindTimeout
	case 413:
		return KindTooLarge
	case 429:
		return KindRateLimited
	case 503, 529:
		return KindUpstreamBusy
	}
	switch {
	case status >= 500:
		return KindUpstreamFailure
	case status >= 400:
		return KindUpstreamRejected
	default:
		// A non-error status reported as a failure means the response itself
		// was unusable, for example an unexpected content type.
		return KindBadResponse
	}
}

// Error is the single error type returned by the Gateway and every adapter.
//
// Only Kind, Detail, and RetryAfter are safe to show a client. Upstream holds
// provider-authored text for server logs and is deliberately excluded from
// Error(), so formatting the error can never leak it.
type Error struct {
	Kind     Kind
	Provider string
	// Status is the provider HTTP status, or 0 when none was received.
	Status int
	// Detail is client-safe text authored by Exec, set only for validation.
	Detail string
	// GenerationID carries the ledger entry ID for non-replayable settled streams.
	GenerationID string
	// RetryAfter is the provider's backoff hint, or 0 when none was given.
	RetryAfter time.Duration
	// Upstream is the provider's message. Server logs only; never a response.
	Upstream string
	// Err is the local cause (context, network, decoding), when there is one.
	Err error
}

func (e *Error) Error() string {
	var b strings.Builder
	b.WriteString("inference: ")
	b.WriteString(string(e.Kind))
	if e.Provider != "" {
		b.WriteString(" provider=" + e.Provider)
	}
	if e.Status != 0 {
		b.WriteString(" status=" + strconv.Itoa(e.Status))
	}
	if e.Detail != "" {
		b.WriteString(": " + e.Detail)
	}
	return b.String()
}

func (e *Error) Unwrap() error { return e.Err }

// Retryable reports whether the failure is worth retrying.
func (e *Error) Retryable() bool { return e.Kind.Retryable() }

// AsError normalizes any error into *Error. Context errors keep their meaning
// so a caller that gave up is never reported as a provider failure.
func AsError(err error) *Error {
	if err == nil {
		return nil
	}
	var typed *Error
	if errors.As(err, &typed) {
		return typed
	}
	switch {
	case errors.Is(err, context.Canceled):
		return &Error{Kind: KindCanceled, Err: err}
	case errors.Is(err, context.DeadlineExceeded):
		return &Error{Kind: KindTimeout, Err: err}
	default:
		return &Error{Kind: KindInternal, Err: err}
	}
}

// invalid builds a client-safe validation error.
func invalid(format string, args ...any) *Error {
	return &Error{Kind: KindInvalidRequest, Detail: fmt.Sprintf(format, args...)}
}
