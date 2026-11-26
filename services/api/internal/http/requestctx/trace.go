package requestctx

import (
	"context"
	"sync/atomic"
)

type traceKey struct{}

type trace struct{ id, parentSpanID string }

// WithTrace records the outcome of validating the inbound traceparent exactly
// once. Empty ids mean the header was absent or invalid; the ctx still counts
// as checked so nothing downstream parses the header again.
func WithTrace(ctx context.Context, traceID, parentSpanID string) context.Context {
	return context.WithValue(ctx, traceKey{}, trace{id: traceID, parentSpanID: parentSpanID})
}

// WithTraceID attaches only the W3C trace id of the inbound request.
func WithTraceID(ctx context.Context, id string) context.Context {
	return WithTrace(ctx, id, "")
}

// TraceChecked reports whether ingress already validated the traceparent.
func TraceChecked(ctx context.Context) bool {
	_, ok := ctx.Value(traceKey{}).(trace)
	return ok
}

// TraceID returns the inbound W3C trace id, or "" when the caller sent none.
func TraceID(ctx context.Context) string {
	value, _ := ctx.Value(traceKey{}).(trace)
	return value.id
}

// ParentSpanID returns the inbound parent span id, or "".
func ParentSpanID(ctx context.Context) string {
	value, _ := ctx.Value(traceKey{}).(trace)
	return value.parentSpanID
}

type scope struct {
	UserID         string
	OrganizationID string
}

type scopeKey struct{}
type scopeSlotKey struct{}
type scopeSlot struct{ value atomic.Pointer[scope] }

// WithScopeSlot installs a mutable slot so outer middleware can observe
// verified identity attached by inner authentication middleware.
func WithScopeSlot(ctx context.Context) context.Context {
	return context.WithValue(ctx, scopeSlotKey{}, &scopeSlot{})
}

// WithScope attaches verified user and organization identifiers to ctx.
func WithScope(ctx context.Context, userID, organizationID string) context.Context {
	value := scope{UserID: userID, OrganizationID: organizationID}
	if slot, ok := ctx.Value(scopeSlotKey{}).(*scopeSlot); ok {
		slot.value.Store(&value)
	}
	return context.WithValue(ctx, scopeKey{}, value)
}

// ScopeFrom returns the verified user and organization identifiers from ctx.
func ScopeFrom(ctx context.Context) (userID, organizationID string) {
	if value, ok := ctx.Value(scopeKey{}).(scope); ok {
		return value.UserID, value.OrganizationID
	}
	if slot, ok := ctx.Value(scopeSlotKey{}).(*scopeSlot); ok {
		if value := slot.value.Load(); value != nil {
			return value.UserID, value.OrganizationID
		}
	}
	return "", ""
}
