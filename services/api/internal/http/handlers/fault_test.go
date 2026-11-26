package handlers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/logging"
	"github.com/exec/api/internal/usage"
)

func captureDefaultLogger(t *testing.T) *bytes.Buffer {
	t.Helper()
	var output bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&output, nil)))
	t.Cleanup(func() { slog.SetDefault(previous) })
	return &output
}

func TestWriteFaultLogsOnlyTheClassOfAServerFailureThroughTheProductionAdapter(t *testing.T) {
	var output bytes.Buffer
	previous := slog.Default()
	slog.SetDefault(logging.New(logging.Config{Service: "t", Env: "test", Level: "debug", Output: &output}))
	t.Cleanup(func() { slog.SetDefault(previous) })
	recorder := httptest.NewRecorder()
	writeFault(recorder, httptest.NewRequest(http.MethodGet, "/", nil), http.StatusServiceUnavailable,
		"usage_unavailable", "Usage could not be saved right now.", fmt.Errorf("open /Users/alice/secret-plan.txt: %w", context.DeadlineExceeded))

	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d", recorder.Code)
	}
	for _, want := range []string{"request failed", "usage_unavailable", "deadline_exceeded"} {
		if !strings.Contains(output.String(), want) {
			t.Errorf("log missing %q: %s", want, output.String())
		}
	}
	for _, leaked := range []string{"/Users/alice", "secret-plan"} {
		if strings.Contains(output.String(), leaked) || strings.Contains(recorder.Body.String(), leaked) {
			t.Errorf("error text %q leaked: %s", leaked, output.String())
		}
	}
}

func TestWriteFaultDoesNotLogAClientMistake(t *testing.T) {
	output := captureDefaultLogger(t)
	writeFault(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil), http.StatusBadRequest,
		"invalid_request", "Usage data is invalid.", errors.New("bad field"))
	if output.Len() != 0 {
		t.Fatalf("a 4xx must not log at error level: %s", output.String())
	}
}

func TestUsageGetDistinguishesValidationErrorsFromRepositoryFailures(t *testing.T) {
	output := captureDefaultLogger(t)
	handler := &Usage{Repository: usage.NewRepository(nil)}

	badReq := httptest.NewRequest(http.MethodGet, "/v1/usage?group_by=invalid_dimension", nil)
	badReq = badReq.WithContext(authmw.WithClerkUserID(badReq.Context(), "user_1"))
	badRec := httptest.NewRecorder()
	handler.Get(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid group_by status = %d, want 400", badRec.Code)
	}
	if output.Len() != 0 {
		t.Fatalf("400 validation error must not log fault: %s", output.String())
	}

	dbReq := httptest.NewRequest(http.MethodGet, "/v1/usage?group_by=day", nil)
	dbReq = dbReq.WithContext(authmw.WithClerkUserID(dbReq.Context(), "user_1"))
	dbRec := httptest.NewRecorder()
	handler.Get(dbRec, dbReq)
	if dbRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("repository failure status = %d, want 503", dbRec.Code)
	}
	if !strings.Contains(output.String(), "usage_unavailable") {
		t.Fatalf("expected 503 fault log, got: %s", output.String())
	}
}

func TestOrganizationUsageGetDistinguishesValidationErrorsFromRepositoryFailures(t *testing.T) {
	output := captureDefaultLogger(t)
	handler := &OrganizationUsage{Repository: usage.NewRepository(nil)}
	auth := authmw.AuthContext{UserID: "user_1", ActiveOrganizationID: "org_1", ActiveOrganizationRole: "org:admin"}

	badReq := httptest.NewRequest(http.MethodGet, "/v1/organizations/org_1/usage?group_by=bad", nil)
	badReq = badReq.WithContext(authmw.WithAuth(badReq.Context(), auth))
	badRec := httptest.NewRecorder()
	handler.Get(badRec, badReq)
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid group_by status = %d, want 400", badRec.Code)
	}
	if output.Len() != 0 {
		t.Fatalf("400 validation error must not log fault: %s", output.String())
	}

	dbReq := httptest.NewRequest(http.MethodGet, "/v1/organizations/org_1/usage?group_by=provider", nil)
	dbReq = dbReq.WithContext(authmw.WithAuth(dbReq.Context(), auth))
	dbRec := httptest.NewRecorder()
	handler.Get(dbRec, dbReq)
	if dbRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("repository failure status = %d, want 503", dbRec.Code)
	}
	if !strings.Contains(output.String(), "usage_unavailable") {
		t.Fatalf("expected 503 fault log, got: %s", output.String())
	}
}
