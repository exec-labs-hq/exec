package media

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/exec/api/internal/inference"
)

func TestFailProviderOutOfCreditsIsGenericAndNotRetryable(t *testing.T) {
	const leak = "openrouter secret detail"
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/v1/media/images", nil)
	fail(recorder, request, &inference.Error{Kind: inference.KindOutOfCredits, Provider: "openrouter", Status: 402, Err: errors.New(leak)})
	var body struct {
		Error struct {
			Code      string         `json:"code"`
			Message   string         `json:"message"`
			Retryable bool           `json:"retryable"`
			Action    map[string]any `json:"action"`
		} `json:"error"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if recorder.Code != http.StatusBadGateway || body.Error.Code != "media_generation_unavailable" || body.Error.Retryable || body.Error.Action != nil {
		t.Fatalf("got %d %+v", recorder.Code, body.Error)
	}
	if body.Error.Message != "Media generation is unavailable right now. Try again later." || recorder.Header().Get("Retry-After") != "" {
		t.Fatalf("bad message: %s", recorder.Body.String())
	}
	for _, forbidden := range []string{leak, "credit", "openrouter", "provider", "402"} {
		if strings.Contains(strings.ToLower(recorder.Body.String()), forbidden) {
			t.Fatalf("public body leaks %q: %s", forbidden, recorder.Body.String())
		}
	}
}
