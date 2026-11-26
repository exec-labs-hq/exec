package observability

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/go-chi/chi/v5"
)

func TestCompletionLogContainsOnlyAllowlistedMetadata(t *testing.T) {
	var output bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&output, &slog.HandlerOptions{Level: slog.LevelDebug}))
	recorder := New(Config{Directory: t.TempDir(), Logger: logger})
	recorder.RecordCompletion(
		"request_123",
		"00-0123456789abcdef0123456789abcdef-0011223344556677-01",
		"/v1/organizations/{organization_id}/usage",
		http.MethodPost,
		http.StatusCreated,
		42_000_000,
		WithScope(requestctx.WithID(context.Background(), "request_123"), "user_123", "org_123"),
	)
	recorder.Close()

	line := output.String()
	for _, expected := range []string{
		`level=INFO`, `msg="http request completed"`, `method=POST`,
		`route=/v1/organizations/{organization_id}/usage`, `status=201`, `duration_ms=42`,
	} {
		if !strings.Contains(line, expected) {
			t.Fatalf("completion log missing %q: %s", expected, line)
		}
	}
	for _, forbidden := range []string{
		"request_123", "user_123", "org_123", "0123456789abcdef", "Bearer", "Authorization",
	} {
		if strings.Contains(line, forbidden) {
			t.Fatalf("completion log leaked %q: %s", forbidden, line)
		}
	}
}

func TestHealthProbeCompletionLogIsDebugOnly(t *testing.T) {
	var output bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&output, &slog.HandlerOptions{Level: slog.LevelInfo}))
	recorder := New(Config{Directory: t.TempDir(), Logger: logger})
	recorder.RecordCompletion("", "", "/health", http.MethodGet, http.StatusOK, time.Millisecond, context.Background())
	recorder.Close()
	if output.Len() != 0 {
		t.Fatalf("health probe logged above debug: %s", output.String())
	}
}

func TestRequestCompletedMatchesCanonicalGoldenAndSchema(t *testing.T) {
	t.Parallel()
	event := requestCompletedEvent{
		Base: Base{
			SchemaVersion: schemaVersion, Severity: "info", OccurredAtMS: 1786970400042, MonotonicMS: 42,
			Sequence: 7, DroppedSinceLast: 3,
			Build:       Build{AppVersion: "0.1.0", CommitSHA: "abc123", Channel: "service", OS: "linux", OSVersion: "6.12", Arch: "amd64"},
			Resource:    Resource{ServiceName: serviceName, Runtime: "api", ProcessEpoch: "11111111-1111-4111-8111-111111111111", PID: 4242, ParentPID: 1, ProcessStartedAt: "2026-08-17T12:00:00Z"},
			Correlation: &Correlation{RequestID: "request_123", TraceID: "0123456789abcdef0123456789abcdef", SpanID: "fedcba9876543210", ParentSpanID: "0011223344556677", UserID: "user_123", OrganizationID: "org_123"},
		},
		Kind:       "request.completed",
		Attributes: requestCompletedAttributes{Route: "/v1/usage", Method: "GET", StatusCode: http.StatusOK, DurationMS: 42, Outcome: "ok"},
	}
	got, err := json.Marshal(event)
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile(repositoryFile(t, "packages/core/test/golden/observability/api-request-completed.v1.json"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != strings.TrimSpace(string(want)) {
		t.Fatalf("golden mismatch\n got: %s\nwant: %s", got, want)
	}
	assertJSONConformsToSchema(t, got)
}

func TestHTTPRecordsSafeScopedAdmissionAndCompletion(t *testing.T) {
	directory := t.TempDir()
	recorder := New(Config{Directory: directory, Build: Build{AppVersion: "test", CommitSHA: "test", Channel: "service"}})
	request := httptest.NewRequest(http.MethodGet, "/v1/usage", nil)
	request.Header.Set("traceparent", "00-0123456789abcdef0123456789abcdef-0011223344556677-01")
	ctx := requestctx.WithID(request.Context(), "request_123")
	request = request.WithContext(WithScope(ctx, "user_123", "org_123"))
	router := chi.NewRouter()
	router.Use(recorder.HTTP)
	router.Get("/v1/usage", func(writer http.ResponseWriter, _ *http.Request) {
		writer.WriteHeader(http.StatusNoContent)
	})
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	recorder.Close()

	lines := persistedLines(t, directory)
	if len(lines) != 4 {
		t.Fatalf("persisted events = %d, want 4", len(lines))
	}
	for _, line := range lines {
		if strings.Contains(line, "alice@example.com") {
			t.Fatalf("concrete request path leaked into diagnostics: %s", line)
		}
		assertJSONConformsToSchema(t, []byte(line))
	}
	if !strings.Contains(lines[0], `"state":"started"`) || !strings.Contains(lines[3], `"state":"shutdown"`) {
		t.Fatalf("missing recorder lifecycle evidence: %#v", lines)
	}
	var completed struct {
		Kind        string `json:"kind"`
		Correlation struct {
			RequestID      string `json:"request_id"`
			TraceID        string `json:"trace_id"`
			ParentSpanID   string `json:"parent_span_id"`
			UserID         string `json:"user_id"`
			OrganizationID string `json:"organization_id"`
		} `json:"correlation"`
		Attributes struct {
			Route  string `json:"route"`
			Status int    `json:"status_code"`
		} `json:"attributes"`
	}
	completion := ""
	for _, line := range lines {
		if strings.Contains(line, `"kind":"request.completed"`) {
			completion = line
			break
		}
	}
	if completion == "" {
		t.Fatal("missing request completion diagnostic")
	}
	if err := json.Unmarshal([]byte(completion), &completed); err != nil {
		t.Fatal(err)
	}
	if completed.Kind != "request.completed" || completed.Attributes.Status != http.StatusNoContent || completed.Attributes.Route != "/v1/usage" {
		t.Fatalf("completion = %#v", completed)
	}
	if completed.Correlation.RequestID != "request_123" || completed.Correlation.TraceID == "" || completed.Correlation.ParentSpanID == "" || completed.Correlation.UserID != "user_123" || completed.Correlation.OrganizationID != "org_123" {
		t.Fatalf("correlation = %#v", completed.Correlation)
	}
	directoryInfo, err := os.Stat(directory)
	if err != nil {
		t.Fatal(err)
	}
	if directoryInfo.Mode().Perm() != 0o700 {
		t.Fatalf("directory mode = %o, want 700", directoryInfo.Mode().Perm())
	}
}

func TestParseTraceparentRejectsMalformedAndZeroIdentifiers(t *testing.T) {
	t.Parallel()
	for _, value := range []string{
		"", "00-00000000000000000000000000000000-0011223344556677-01", "0G-0123456789abcdef0123456789abcdef-0011223344556677-01", "0A-0123456789abcdef0123456789abcdef-0011223344556677-01",
		"00-0123456789abcdef0123456789abcdef-0000000000000000-01", "ff-0123456789abcdef0123456789abcdef-0011223344556677-01", "00-0123456789abcdef0123456789abcdef-0011223344556677-ZZ",
	} {
		if _, _, ok := ParseTraceparent(value); ok {
			t.Fatalf("ParseTraceparent(%q) accepted an invalid header", value)
		}
	}
	traceID, spanID, ok := ParseTraceparent("00-0123456789abcdef0123456789abcdef-0011223344556677-01")
	if !ok || traceID != "0123456789abcdef0123456789abcdef" || spanID != "0011223344556677" {
		t.Fatalf("unexpected valid traceparent result: %q %q %v", traceID, spanID, ok)
	}
}

func TestLifecycleRecordRetainsAReservedQueueSlotDuringSaturation(t *testing.T) {
	recorder := &Recorder{
		level: debug,
		queue: make(chan Event, queueCapacity+1),
	}
	event := recorderLifecycleEvent{Base: Base{Severity: "info"}}
	for range queueCapacity {
		recorder.enqueue(event)
	}
	if got := len(recorder.queue); got != queueCapacity {
		t.Fatalf("normal queue length = %d, want %d", got, queueCapacity)
	}
	recorder.enqueueForced(event)
	if got := len(recorder.queue); got != queueCapacity+1 {
		t.Fatalf("lifecycle record did not use reserved queue slot: got %d", got)
	}
}

func TestForcedLifecycleRecordBypassesFieldLevelFilter(t *testing.T) {
	recorder := &Recorder{
		level: fatal,
		queue: make(chan Event, 1),
	}
	recorder.enqueueForced(recorderLifecycleEvent{Base: Base{Severity: "info"}})
	if got := len(recorder.queue); got != 1 {
		t.Fatalf("forced lifecycle record was filtered at field level")
	}
}

func persistedLines(t *testing.T, directory string) []string {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(directory, "*.jsonl"))
	if err != nil || len(paths) != 1 {
		t.Fatalf("diagnostic segments = %#v, err = %v", paths, err)
	}
	info, err := os.Stat(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("segment mode = %o, want 600", info.Mode().Perm())
	}
	contents, err := os.ReadFile(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	return strings.Split(strings.TrimSpace(string(contents)), "\n")
}

func repositoryFile(t *testing.T, relative string) string {
	t.Helper()
	_, source, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot resolve test source")
	}
	return filepath.Join(filepath.Dir(source), "..", "..", "..", "..", relative)
}

func assertJSONConformsToSchema(t *testing.T, raw []byte) {
	t.Helper()
	schemaRaw, err := os.ReadFile(repositoryFile(t, "packages/core/src/diagnostics/contract.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	var root map[string]any
	var value any
	if err := json.Unmarshal(schemaRaw, &root); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &value); err != nil {
		t.Fatal(err)
	}
	if err := validate(value, root, root); err != nil {
		t.Fatalf("canonical schema validation failed: %v\nrecord: %s", err, raw)
	}
}

func validate(value any, schema, root map[string]any) error {
	if reference, ok := schema["$ref"].(string); ok {
		const prefix = "#/definitions/"
		if !strings.HasPrefix(reference, prefix) {
			return fmtError("unsupported schema reference %q", reference)
		}
		definitions, _ := root["definitions"].(map[string]any)
		target, ok := definitions[strings.TrimPrefix(reference, prefix)].(map[string]any)
		if !ok {
			return fmtError("missing schema reference %q", reference)
		}
		return validate(value, target, root)
	}
	if options, ok := schema["anyOf"].([]any); ok {
		for _, option := range options {
			if candidate, ok := option.(map[string]any); ok && validate(value, candidate, root) == nil {
				return nil
			}
		}
		return fmtError("value matches no schema variant")
	}
	if options, ok := schema["oneOf"].([]any); ok {
		return validate(value, map[string]any{"anyOf": options}, root)
	}
	if constant, exists := schema["const"]; exists && value != constant {
		return fmtError("value %v does not equal %v", value, constant)
	}
	if enum, ok := schema["enum"].([]any); ok {
		for _, allowed := range enum {
			if value == allowed {
				goto typeCheck
			}
		}
		return fmtError("value %v is outside enum", value)
	}
typeCheck:
	switch schema["type"] {
	case "object":
		object, ok := value.(map[string]any)
		if !ok {
			return fmtError("value is not an object")
		}
		properties, _ := schema["properties"].(map[string]any)
		if required, ok := schema["required"].([]any); ok {
			for _, field := range required {
				name := field.(string)
				if _, exists := object[name]; !exists {
					return fmtError("missing required field %s", name)
				}
			}
		}
		for name, child := range object {
			property, known := properties[name].(map[string]any)
			if !known {
				if schema["additionalProperties"] == false {
					return fmtError("unexpected field %s", name)
				}
				continue
			}
			if err := validate(child, property, root); err != nil {
				return fmtError("field %s: %v", name, err)
			}
		}
	case "string":
		if _, ok := value.(string); !ok {
			return fmtError("value is not a string")
		}
	case "integer":
		if number, ok := value.(float64); !ok || number != float64(int64(number)) {
			return fmtError("value is not an integer")
		}
	case "boolean":
		if _, ok := value.(bool); !ok {
			return fmtError("value is not a boolean")
		}
	}
	return nil
}

func fmtError(format string, values ...any) error { return fmt.Errorf(format, values...) }
