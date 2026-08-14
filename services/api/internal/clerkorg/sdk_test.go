package clerkorg

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/clerk/clerk-sdk-go/v2"
)

func apiError(status int, header http.Header) error {
	response := &clerk.APIResponse{StatusCode: status, Header: header}
	failure := &clerk.APIErrorResponse{HTTPStatusCode: status}
	failure.Response = response
	return failure
}

func TestClientErrorsAreDefiniteFailuresAndServerErrorsAreUncertain(t *testing.T) {
	t.Parallel()
	cases := map[int]struct {
		outcome Outcome
		code    string
	}{
		http.StatusBadRequest:          {OutcomeFailure, CodeRejected},
		http.StatusUnauthorized:        {OutcomeFailure, CodeUnauthorized},
		http.StatusForbidden:           {OutcomeFailure, CodeUnauthorized},
		http.StatusNotFound:            {OutcomeFailure, CodeNotFound},
		http.StatusConflict:            {OutcomeFailure, CodeConflict},
		http.StatusUnprocessableEntity: {OutcomeFailure, CodeConflict},
		http.StatusTooManyRequests:     {OutcomeFailure, CodeRateLimited},
		http.StatusInternalServerError: {OutcomeUncertain, CodeUnavailable},
		http.StatusBadGateway:          {OutcomeUncertain, CodeUnavailable},
		http.StatusGatewayTimeout:      {OutcomeUncertain, CodeUnavailable},
	}
	for status, want := range cases {
		classified, ok := AsError(classify(apiError(status, nil)))
		if !ok {
			t.Fatalf("status %d did not classify", status)
		}
		if classified.Outcome != want.outcome || classified.Code != want.code {
			t.Fatalf("status %d classified as %s/%s, want %s/%s",
				status, classified.Outcome, classified.Code, want.outcome, want.code)
		}
	}
}

func TestTransportAndDeadlineFailuresAreUncertainSoTheyAreNeverBlindlyRetried(t *testing.T) {
	t.Parallel()
	for _, err := range []error{
		context.DeadlineExceeded,
		context.Canceled,
		errors.New("dial tcp: connection reset by peer"),
	} {
		if !IsUncertain(classify(err)) {
			t.Fatalf("error %v must classify as uncertain", err)
		}
	}
}

func TestSuccessAndNilClassifyToNothing(t *testing.T) {
	t.Parallel()
	if classify(nil) != nil {
		t.Fatal("nil must not become an error")
	}
	if IsUncertain(nil) {
		t.Fatal("nil must not be uncertain")
	}
}

func TestRetryAfterIsHonouredWithinSaneBounds(t *testing.T) {
	t.Parallel()
	header := http.Header{}
	header.Set("Retry-After", "30")
	classified, _ := AsError(classify(apiError(http.StatusTooManyRequests, header)))
	if classified.RetryAfter != 30*time.Second {
		t.Fatalf("retry after = %s", classified.RetryAfter)
	}
	for _, raw := range []string{"", "not-a-number", "-5", "99999"} {
		header.Set("Retry-After", raw)
		classified, _ = AsError(classify(apiError(http.StatusTooManyRequests, header)))
		if classified.RetryAfter != 0 {
			t.Fatalf("Retry-After %q produced %s", raw, classified.RetryAfter)
		}
	}
}

func TestErrorCarriesNoProviderDetail(t *testing.T) {
	t.Parallel()
	// The provider body is deliberately unreachable from the classified error,
	// so a raw Clerk response can never reach a log or a client.
	failure := &clerk.APIErrorResponse{HTTPStatusCode: http.StatusBadRequest,
		Errors: []clerk.Error{{Code: "form_param_nil", Message: "secret detail"}}}
	failure.Response = &clerk.APIResponse{StatusCode: http.StatusBadRequest, RawJSON: []byte(`{"secret":"detail"}`)}
	classified := classify(failure)
	if classified.Error() != CodeRejected {
		t.Fatalf("error text = %q, want the safe code only", classified.Error())
	}
}

func TestOperationMetadataIsOmittedWhenThereIsNoOperation(t *testing.T) {
	t.Parallel()
	metadata, err := operationMetadata("")
	if err != nil || metadata != nil {
		t.Fatalf("metadata = %v err = %v", metadata, err)
	}
	metadata, err = operationMetadata("operation-1")
	if err != nil || metadata == nil || string(*metadata) != `{"exec_operation_id":"operation-1"}` {
		t.Fatalf("metadata = %s err = %v", *metadata, err)
	}
}

func TestBoundedLimitAlwaysProducesAFiniteProviderPage(t *testing.T) {
	t.Parallel()
	for requested, want := range map[int]int{0: 100, -1: 100, 25: 25, 10000: 500} {
		if got := boundedLimit(requested); got != want {
			t.Fatalf("boundedLimit(%d)=%d want %d", requested, got, want)
		}
	}
}
