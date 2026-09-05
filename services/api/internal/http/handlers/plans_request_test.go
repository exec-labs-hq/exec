package handlers

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The plan comment endpoint carries no length limit of its own, on purpose. The
// request ceiling is therefore the only bound a person can hit, and hitting it
// must produce an answer they can act on rather than "that request could not be
// read", which says nothing about what to do next.
func TestOversizedRequestIsDistinguishedFromMalformedOne(t *testing.T) {
	oversized := `{"body":"` + strings.Repeat("x", maxPlanRequestBytes+1024) + `"}`
	var target struct {
		Body string `json:"body"`
	}

	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(oversized))
	request.Header.Set("Content-Type", "application/json")
	if err := decodePlanJSON(recorder, request, &target); !errors.Is(err, errRequestTooLarge) {
		t.Fatalf("oversized body err = %v, want errRequestTooLarge", err)
	}

	recorder = httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"body":`))
	request.Header.Set("Content-Type", "application/json")
	err := decodePlanJSON(recorder, request, &target)
	if err == nil || errors.Is(err, errRequestTooLarge) {
		t.Fatalf("malformed body err = %v, want a plain decode error", err)
	}

	// A comment that fits must still be accepted whole: this is the size the
	// domain no longer refuses, and the reason the caps were removed at all.
	large := `{"body":"` + strings.Repeat("y", 512*1024) + `"}`
	recorder = httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(large))
	request.Header.Set("Content-Type", "application/json")
	if err := decodePlanJSON(recorder, request, &target); err != nil {
		t.Fatalf("half-megabyte comment err = %v, want nil", err)
	}
	if len(target.Body) != 512*1024 {
		t.Fatalf("decoded %d bytes, want %d", len(target.Body), 512*1024)
	}
}
