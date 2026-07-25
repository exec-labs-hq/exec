package reliability

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestServiceErrorJSONUsesStableContract(t *testing.T) {
	err := NewError("unavailable", "Inference provider is unavailable.", true).
		WithRequestID("request-1").
		WithAction("retry", "Try again")
	body, marshalErr := json.Marshal(err)
	if marshalErr != nil {
		t.Fatal(marshalErr)
	}
	got := string(body)
	for _, field := range []string{`"code":"unavailable"`, `"request_id":"request-1"`, `"retryable":true`, `"action":{"kind":"retry","label":"Try again"}`} {
		if !strings.Contains(got, field) {
			t.Fatalf("JSON %q does not contain %q", got, field)
		}
	}
	if strings.Contains(got, "operation_id") {
		t.Fatalf("empty optional operation id was serialized: %s", got)
	}
}

func TestInternalErrorUsesFixedSafeCopy(t *testing.T) {
	err := InternalError()
	if err.Code != "internal" || err.Retryable || strings.Contains(err.Message, "secret") {
		t.Fatalf("unexpected internal error: %#v", err)
	}
}

func TestTerminalStateValuesMatchContract(t *testing.T) {
	if Succeeded != "succeeded" || Failed != "failed" || Cancelled != "cancelled" || TimedOut != "timed_out" {
		t.Fatal("terminal state contract changed")
	}
}
