package logging

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/exec/api/internal/http/requestctx"
	"github.com/exec/api/internal/observability"
	"github.com/jackc/pgx/v5/pgconn"
)

func decode(t *testing.T, buffer *bytes.Buffer) map[string]any {
	t.Helper()
	var line map[string]any
	if err := json.Unmarshal(buffer.Bytes(), &line); err != nil {
		t.Fatalf("log line is not JSON: %v\n%s", err, buffer.String())
	}
	return line
}

func TestNewWritesJSONWithStaticFields(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{Service: "exec-api", Env: "staging", Version: "1.2.3", Commit: "abc", Level: "info", Output: &out})
	logger.Info("hello")
	line := decode(t, &out)
	for key, want := range map[string]string{
		"service": "exec-api", "env": "staging", "version": "1.2.3",
		"commit": "abc", "component": "api", "msg": "hello",
	} {
		if line[key] != want {
			t.Errorf("%s = %v, want %s", key, line[key], want)
		}
	}
	timeStr, _ := line["time"].(string)
	if !regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`).MatchString(timeStr) {
		t.Fatalf("time = %q, want UTC ISO 8601 with milliseconds", timeStr)
	}
}

func TestNewAddsRequestCorrelationFromContext(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{Env: "staging", Level: "info", Output: &out}).With("component", "test")
	ctx := requestctx.WithTraceID(requestctx.WithID(context.Background(), "req-1"), "0123456789abcdef0123456789abcdef")
	ctx = observability.WithScope(ctx, "user_1", "org_1")
	logger.InfoContext(ctx, "scoped")
	line := decode(t, &out)
	for key, want := range map[string]string{
		"request_id": "req-1", "trace_id": "0123456789abcdef0123456789abcdef",
		"user_id": "user_1", "organization_id": "org_1", "component": "test",
	} {
		if line[key] != want {
			t.Errorf("%s = %v, want %s", key, line[key], want)
		}
	}
}

func TestNewRedactsSensitiveKeys(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{Env: "staging", Level: "info", Output: &out})
	logger.Info("x", "authorization", "Bearer abc", "api_key", "sk-1", "Password", "pw", "route", "/v1/usage")
	text := out.String()
	for _, leaked := range []string{"Bearer abc", "sk-1", `"pw"`} {
		if strings.Contains(text, leaked) {
			t.Fatalf("sensitive value %q leaked: %s", leaked, text)
		}
	}
	if decode(t, &out)["route"] != "/v1/usage" {
		t.Fatal("non-sensitive field was altered")
	}
}

func TestNewFallsBackToInfoOnUnknownLevel(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{Env: "staging", Level: "loud", Output: &out})
	logger.Debug("hidden")
	logger.Info("shown")
	if strings.Contains(out.String(), "hidden") || !strings.Contains(out.String(), "shown") {
		t.Fatalf("unexpected output: %s", out.String())
	}
}

func TestDevelopmentUsesText(t *testing.T) {
	var out bytes.Buffer
	New(Config{Env: "development", Level: "info", Output: &out}).Info("hello")
	if json.Valid(out.Bytes()) {
		t.Fatalf("development output should be text: %s", out.String())
	}
}

func TestComponentOverrideAndReservedKeyProtection(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{
		Service: "exec-api", Env: "staging", Version: "1.2.3", Commit: "abc", Level: "info", Output: &out,
	}).With(
		"component", "auth",
		"service", "spoofed-service",
		"env", "spoofed-env",
		"version", "9.9.9",
		"commit", "spoofed-commit",
		"user_id", "spoofed-user",
	)
	ctx := requestctx.WithTraceID(requestctx.WithID(context.Background(), "req-real"), "0123456789abcdef0123456789abcdef")
	ctx = observability.WithScope(ctx, "user-real", "org-real")
	logger.InfoContext(ctx, "checked",
		"time", "1999-01-01T00:00:00.000Z",
		"level", "DEBUG",
		"msg", "spoofed-msg",
		"request_id", "spoofed-req",
		"trace_id", "spoofed-trace",
		"user_id", "spoofed-user-2",
		"organization_id", "spoofed-org",
	)
	raw := out.String()
	if strings.Count(raw, `"component":`) != 1 {
		t.Fatalf("expected component once, got: %s", raw)
	}
	line := decode(t, &out)
	for key, want := range map[string]string{
		"service":         "exec-api",
		"env":             "staging",
		"version":         "1.2.3",
		"commit":          "abc",
		"component":       "auth",
		"msg":             "checked",
		"level":           "INFO",
		"request_id":      "req-real",
		"trace_id":        "0123456789abcdef0123456789abcdef",
		"user_id":         "user-real",
		"organization_id": "org-real",
	} {
		if line[key] != want {
			t.Errorf("%s = %v, want %s", key, line[key], want)
		}
	}
	for _, spoof := range []string{"spoofed-", "1999-01-01", "9.9.9"} {
		if strings.Contains(raw, spoof) {
			t.Fatalf("spoofed value %q leaked into log: %s", spoof, raw)
		}
	}
}

func TestWithGroupKeepsCorrelationAndComponentAtTopLevel(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{
		Service: "exec-api", Env: "staging", Version: "1.0.0", Commit: "abc", Level: "info", Output: &out,
	}).WithGroup("http").With("component", "router", "method", "GET")
	ctx := requestctx.WithTraceID(requestctx.WithID(context.Background(), "req-g"), "0123456789abcdef0123456789abcdef")
	ctx = observability.WithScope(ctx, "user-g", "org-g")
	logger.InfoContext(ctx, "grouped log", "status", 200)

	line := decode(t, &out)
	for key, want := range map[string]string{
		"component":       "router",
		"request_id":      "req-g",
		"trace_id":        "0123456789abcdef0123456789abcdef",
		"user_id":         "user-g",
		"organization_id": "org-g",
	} {
		if line[key] != want {
			t.Errorf("top-level %s = %v, want %s (full line: %s)", key, line[key], want, out.String())
		}
	}
	group, ok := line["http"].(map[string]any)
	if !ok || group["method"] != "GET" || group["status"] != float64(200) {
		t.Fatalf("http group = %#v, full line: %s", line["http"], out.String())
	}
	if _, exists := group["request_id"]; exists {
		t.Fatalf("correlation field nested inside group: %s", out.String())
	}
}

func TestRedactsSensitiveGroupsErrorsAndStructuredValues(t *testing.T) {
	var out bytes.Buffer
	logger := New(Config{Env: "staging", Level: "info", Output: &out})

	pgErr := &pgconn.PgError{
		Code:    "23505",
		Message: "duplicate key value violates unique constraint",
		Detail:  "Key (email)=(alice@example.com) already exists.",
	}
	urlErr := errors.New("connect postgres://dbuser:supersecret@db.internal:5432/exec failed")
	type nestedPayload struct {
		APIToken string `json:"api_token"`
		Endpoint string `json:"endpoint"`
		Safe     string `json:"safe"`
	}
	longTail := strings.Repeat("a", 4095) + "🔥extra"
	logger.WithGroup("token").Info("checked",
		"group_leaf", "group-secret-val",
	)
	firstLine := out.String()
	if strings.Contains(firstLine, "group-secret-val") {
		t.Fatalf("WithGroup(token) value leaked: %s", firstLine)
	}

	out.Reset()
	logger.Info("complex",
		slog.Group("authorization", slog.String("header", "Bearer secret-group-token")),
		"pg_error", pgErr,
		"url_error", urlErr,
		"url_string", "https://alice:hunter2@example.com/path",
		"map_val", map[string]any{"secret_key": "map-secret-123", "ok": "fine"},
		"struct_val", nestedPayload{APIToken: "struct-secret-456", Endpoint: "redis://:redispass@cache:6379", Safe: "kept"},
		"long_str", longTail,
	)
	text := out.String()
	for _, leaked := range []string{
		"secret-group-token",
		"alice@example.com",
		"duplicate key value",
		"supersecret",
		"hunter2",
		"map-secret-123",
		"struct-secret-456",
		"redispass",
		"🔥",
	} {
		if strings.Contains(text, leaked) {
			t.Fatalf("sensitive value %q leaked into log: %s", leaked, text)
		}
	}
	line := decode(t, &out)
	if line["pg_error"] != "sqlstate:23505" {
		t.Fatalf("pg_error = %v, want sqlstate:23505", line["pg_error"])
	}
	if line["url_error"] != "error" {
		t.Fatalf("url_error = %v", line["url_error"])
	}
	if line["url_string"] != "https://[REDACTED]@example.com/path" {
		t.Fatalf("url_string = %v", line["url_string"])
	}
	longGot, _ := line["long_str"].(string)
	if len(longGot) > 4096 || len(longGot) != 4095 || !utf8.ValidString(longGot) {
		t.Fatalf("long_str len = %d valid=%v", len(longGot), utf8.ValidString(longGot))
	}
}

func TestErrorClassIsClosedVocabulary(t *testing.T) {
	cases := map[string]error{
		"sqlstate:23505":    &pgconn.PgError{Code: "23505", Message: "Key (email)=(a@b.c)"},
		"sqlstate:unknown":  &pgconn.PgError{Code: "free text /etc/passwd"},
		"deadline_exceeded": fmt.Errorf("read /home/u/x: %w", context.DeadlineExceeded),
		"error":             errors.New("postgres://u:p@h/db /Users/a/b"),
	}
	for want, err := range cases {
		if got := ErrorClass(err); got != want {
			t.Errorf("ErrorClass = %q, want %q", got, want)
		}
	}
}
