package inference

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
)

func TestKindForStatusCoversEveryProviderStatus(t *testing.T) {
	t.Parallel()
	want := map[int]Kind{
		200: KindBadResponse, 400: KindInvalidRequest, 401: KindProviderCredentials, 402: KindOutOfCredits,
		403: KindForbidden, 404: KindModelUnavailable, 408: KindTimeout, 409: KindUpstreamRejected,
		410: KindUpstreamRejected, 413: KindTooLarge, 418: KindUpstreamRejected, 422: KindInvalidRequest,
		429: KindRateLimited, 500: KindUpstreamFailure, 502: KindUpstreamFailure, 503: KindUpstreamBusy,
		504: KindTimeout, 524: KindTimeout, 529: KindUpstreamBusy, 599: KindUpstreamFailure,
	}
	for status, kind := range want {
		if got := KindForStatus(status); got != kind {
			t.Errorf("KindForStatus(%d) = %s, want %s", status, got, kind)
		}
	}
}

func TestRetryableKinds(t *testing.T) {
	t.Parallel()
	retryable := []Kind{KindTimeout, KindRateLimited, KindUpstreamFailure, KindUpstreamBusy, KindNetwork, KindBadResponse, KindIdempotencyInProgress}
	final := []Kind{KindInvalidRequest, KindModelNotAllowed, KindNotSupported, KindProviderCredentials,
		KindOutOfCredits, KindForbidden, KindModelUnavailable, KindTooLarge, KindUpstreamRejected, KindCanceled, KindInternal,
		KindIdempotencyMismatch, KindIdempotencyOutcomeUnknown}
	for _, kind := range retryable {
		if !kind.Retryable() {
			t.Errorf("%s should be retryable", kind)
		}
	}
	for _, kind := range final {
		if kind.Retryable() {
			t.Errorf("%s should not be retryable", kind)
		}
	}
}

func TestAsErrorKeepsContextMeaning(t *testing.T) {
	t.Parallel()
	if AsError(nil) != nil {
		t.Fatal("nil error must stay nil")
	}
	if kind := AsError(fmt.Errorf("wrapped: %w", context.Canceled)).Kind; kind != KindCanceled {
		t.Errorf("canceled -> %s", kind)
	}
	if kind := AsError(context.DeadlineExceeded).Kind; kind != KindTimeout {
		t.Errorf("deadline -> %s", kind)
	}
	if kind := AsError(errors.New("boom")).Kind; kind != KindInternal {
		t.Errorf("unknown -> %s", kind)
	}
	typed := &Error{Kind: KindRateLimited}
	if AsError(fmt.Errorf("wrapped: %w", typed)) != typed {
		t.Error("typed error must be returned as-is")
	}
}

func TestErrorTextNeverIncludesUpstreamMessage(t *testing.T) {
	t.Parallel()
	err := &Error{Kind: KindInvalidRequest, Provider: "openrouter", Status: 400,
		Upstream: "prompt contains secret-customer-data", Err: errors.New("local cause")}
	text := err.Error()
	if strings.Contains(text, "secret-customer-data") {
		t.Fatalf("Error() leaked upstream text: %s", text)
	}
	if !strings.Contains(text, "invalid_request") || !strings.Contains(text, "status=400") {
		t.Fatalf("Error() missing classification: %s", text)
	}
}
