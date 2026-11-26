// Package observability owns the API's bounded diagnostic envelope.
//
// The canonical schema is authored in packages/core. Go deliberately uses
// hand-written closed types and golden tests instead of claiming unsupported
// generated bindings. No event exposes a free-form attribute map.
package observability

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/exec/api/internal/http/requestctx"
)

const (
	schemaVersion = 1
	serviceName   = "exec.api"
)

var (
	opaqueID   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
	route      = regexp.MustCompile(`^/[A-Za-z0-9_./{}-]{0,255}$`)
	httpMethod = regexp.MustCompile(`^[A-Z]{1,16}$`)
)

// Build identifies the exact executable that produced an event.
type Build struct {
	AppVersion string `json:"app_version"`
	CommitSHA  string `json:"commit_sha"`
	Channel    string `json:"channel"`
	OS         string `json:"os"`
	OSVersion  string `json:"os_version"`
	Arch       string `json:"arch"`
}

// Resource identifies one process epoch so its sequence is meaningful.
type Resource struct {
	ServiceName      string `json:"service_name"`
	Runtime          string `json:"runtime"`
	ProcessEpoch     string `json:"process_epoch"`
	PID              int    `json:"pid"`
	ParentPID        int    `json:"parent_pid"`
	ProcessStartedAt string `json:"process_started_at"`
}

// Correlation contains only opaque identifiers. It never holds request data.
type Correlation struct {
	RequestID      string `json:"request_id,omitempty"`
	TraceID        string `json:"trace_id,omitempty"`
	SpanID         string `json:"span_id,omitempty"`
	ParentSpanID   string `json:"parent_span_id,omitempty"`
	UserID         string `json:"user_id,omitempty"`
	OrganizationID string `json:"organization_id,omitempty"`
}

// Base is flattened into each typed event to match the generated JSON schema.
type Base struct {
	SchemaVersion    int          `json:"schema_version"`
	Severity         string       `json:"severity"`
	OccurredAtMS     int64        `json:"occurred_at_ms"`
	MonotonicMS      int64        `json:"monotonic_ms"`
	Sequence         uint64       `json:"sequence"`
	DroppedSinceLast uint64       `json:"dropped_since_last"`
	Build            Build        `json:"build"`
	Resource         Resource     `json:"resource"`
	Correlation      *Correlation `json:"correlation,omitempty"`
}

type requestAdmittedAttributes struct {
	Route  string `json:"route"`
	Method string `json:"method"`
}

type requestCompletedAttributes struct {
	Route      string `json:"route"`
	Method     string `json:"method"`
	StatusCode int    `json:"status_code"`
	DurationMS int64  `json:"duration_ms"`
	Outcome    string `json:"outcome"`
}

type recorderLifecycleAttributes struct {
	State      string `json:"state"`
	ReasonCode string `json:"reason_code"`
}

type apiPanicAttributes struct {
	Route     string `json:"route"`
	PanicType string `json:"panic_type"`
	Stack     string `json:"stack"`
}

type requestAdmittedEvent struct {
	Base
	Kind       string                    `json:"kind"`
	Attributes requestAdmittedAttributes `json:"attributes"`
}

type requestCompletedEvent struct {
	Base
	Kind       string                     `json:"kind"`
	Attributes requestCompletedAttributes `json:"attributes"`
}

type recorderLifecycleEvent struct {
	Base
	Kind       string                      `json:"kind"`
	Attributes recorderLifecycleAttributes `json:"attributes"`
}

type apiPanicEvent struct {
	Base
	Kind       string             `json:"kind"`
	Attributes apiPanicAttributes `json:"attributes"`
}

// Event has no externally implementable escape hatch. Writers can therefore
// only persist the reviewed typed variants in this package.
type Event interface {
	diagnosticEvent()
	withDropped(uint64) Event
}

func (requestAdmittedEvent) diagnosticEvent()   {}
func (requestCompletedEvent) diagnosticEvent()  {}
func (recorderLifecycleEvent) diagnosticEvent() {}
func (apiPanicEvent) diagnosticEvent()          {}

func (event requestAdmittedEvent) withDropped(dropped uint64) Event {
	event.DroppedSinceLast = dropped
	return event
}

func (event requestCompletedEvent) withDropped(dropped uint64) Event {
	event.DroppedSinceLast = dropped
	return event
}

func (event recorderLifecycleEvent) withDropped(dropped uint64) Event {
	event.DroppedSinceLast = dropped
	return event
}

func (event apiPanicEvent) withDropped(dropped uint64) Event {
	event.DroppedSinceLast = dropped
	return event
}

func withScopeSlot(ctx context.Context) context.Context {
	return requestctx.WithScopeSlot(ctx)
}

// WithScope attaches identity derived from a verified server-side session.
// Callers must not use request headers or request bodies as identity sources.
func WithScope(ctx context.Context, userID, organizationID string) context.Context {
	return requestctx.WithScope(ctx, safeOpaqueID(userID), safeOpaqueID(organizationID))
}

func scope(ctx context.Context) Correlation {
	userID, organizationID := requestctx.ScopeFrom(ctx)
	return Correlation{UserID: userID, OrganizationID: organizationID}
}

// ScopeFrom returns the verified user and organization ids for log correlation.
func ScopeFrom(ctx context.Context) (userID, organizationID string) {
	return requestctx.ScopeFrom(ctx)
}

// ParseTraceparent accepts a W3C traceparent header without making tracing a
// runtime dependency. Invalid values are intentionally ignored.
func ParseTraceparent(value string) (traceID, parentSpanID string, ok bool) {
	// Fixed layout: 2-32-16-2 hex fields and three separators. Checking the
	// length first means a hostile header is rejected before any allocation.
	const width = 2 + 1 + 32 + 1 + 16 + 1 + 2
	if len(value) != width && len(strings.TrimSpace(value)) != width {
		return "", "", false
	}
	if len(value) != width {
		value = strings.TrimSpace(value)
	}
	if value[2] != '-' || value[35] != '-' || value[52] != '-' ||
		!lowerHex(value[0:2]) || value[0:2] == "ff" || !lowerHex(value[3:35]) || !lowerHex(value[36:52]) || !lowerHex(value[53:55]) {
		return "", "", false
	}
	if allZero(value[3:35]) || allZero(value[36:52]) {
		return "", "", false
	}
	return value[3:35], value[36:52], true
}

func lowerHex(value string) bool {
	for i := 0; i < len(value); i++ {
		c := value[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

func allZero(value string) bool {
	for i := 0; i < len(value); i++ {
		if value[i] != '0' {
			return false
		}
	}
	return true
}

func correlation(ctx context.Context, requestID, traceparent string) *Correlation {
	value := scope(ctx)
	value.RequestID = safeOpaqueID(requestID)
	if requestctx.TraceChecked(ctx) {
		value.TraceID = requestctx.TraceID(ctx)
		value.ParentSpanID = requestctx.ParentSpanID(ctx)
	} else if traceID, parentSpanID, ok := ParseTraceparent(traceparent); ok {
		// Standalone callers without ingress still get validated correlation.
		value.TraceID = traceID
		value.ParentSpanID = parentSpanID
	}
	if value == (Correlation{}) {
		return nil
	}
	return &value
}

func safeOpaqueID(value string) string {
	if opaqueID.MatchString(value) {
		return value
	}
	return ""
}

func validateRoute(value string) (string, error) {
	if !route.MatchString(value) {
		return "", errors.New("diagnostic route is not a safe route template")
	}
	return value, nil
}
