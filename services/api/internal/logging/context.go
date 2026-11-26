package logging

import (
	"context"
	"log/slog"
	"slices"

	"github.com/exec/api/internal/http/requestctx"
)

type groupedAttr struct {
	groups []string
	attr   slog.Attr
}

// contextHandler adds request correlation to every record logged with a
// context, so call sites never pass request_id or user_id by hand and an
// operator can follow one request across every line it produced.
type contextHandler struct {
	base      slog.Handler
	component string
	groups    []string
	attrs     []groupedAttr
}

func (h contextHandler) Enabled(ctx context.Context, level slog.Level) bool {
	return h.base.Enabled(ctx, level)
}

func (h contextHandler) Handle(ctx context.Context, record slog.Record) error {
	component := h.component
	if component == "" {
		component = defaultComponent
	}
	items := slices.Clone(h.attrs)
	record.Attrs(func(attr slog.Attr) bool {
		items = consumeAttr(items, h.groups, attr, &component)
		return true
	})
	out := slog.NewRecord(record.Time, record.Level, record.Message, record.PC)
	out.AddAttrs(slog.String("component", component))
	if id := requestctx.ID(ctx); id != "" {
		out.AddAttrs(slog.String("request_id", id))
	}
	if id := requestctx.TraceID(ctx); id != "" {
		out.AddAttrs(slog.String("trace_id", id))
	}
	userID, organizationID := requestctx.ScopeFrom(ctx)
	if userID != "" {
		out.AddAttrs(slog.String("user_id", userID))
	}
	if organizationID != "" {
		out.AddAttrs(slog.String("organization_id", organizationID))
	}
	out.AddAttrs(buildGroupTree(items)...)
	return h.base.Handle(ctx, out)
}

// WithAttrs and WithGroup keep correlation fields and component at the top
// level while stripping caller attributes that collide with reserved keys.
func (h contextHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	component := h.component
	if component == "" {
		component = defaultComponent
	}
	items := slices.Clone(h.attrs)
	for _, attr := range attrs {
		items = consumeAttr(items, h.groups, attr, &component)
	}
	return contextHandler{
		base:      h.base,
		component: component,
		groups:    slices.Clone(h.groups),
		attrs:     items,
	}
}

func (h contextHandler) WithGroup(name string) slog.Handler {
	if name == "" || (len(h.groups) == 0 && (isReservedKey(name) || name == "component")) {
		return h
	}
	groups := append(slices.Clone(h.groups), name)
	return contextHandler{
		base:      h.base,
		component: h.component,
		groups:    groups,
		attrs:     slices.Clone(h.attrs),
	}
}

func consumeAttr(items []groupedAttr, groups []string, attr slog.Attr, component *string) []groupedAttr {
	attr.Value = attr.Value.Resolve()
	if attr.Value.Kind() == slog.KindGroup {
		groupAttrs := attr.Value.Group()
		if attr.Key == "" {
			for _, child := range groupAttrs {
				items = consumeAttr(items, groups, child, component)
			}
			return items
		}
		if len(groups) == 0 && (isReservedKey(attr.Key) || attr.Key == "component") {
			return items
		}
		nested := append(slices.Clone(groups), attr.Key)
		for _, child := range groupAttrs {
			items = consumeAttr(items, nested, child, component)
		}
		return items
	}
	if attr.Key == "component" {
		if attr.Value.Kind() == slog.KindString && attr.Value.String() != "" {
			*component = attr.Value.String()
		}
		return items
	}
	if attr.Key == "" || isReservedKey(attr.Key) {
		return items
	}
	return append(items, groupedAttr{groups: groups, attr: attr})
}

func isReservedKey(key string) bool {
	switch key {
	case "time", "level", "msg", "service", "env", "version", "commit",
		"request_id", "trace_id", "user_id", "organization_id":
		return true
	default:
		return false
	}
}

func buildGroupTree(items []groupedAttr) []slog.Attr {
	if len(items) == 0 {
		return nil
	}
	out := make([]slog.Attr, 0, len(items))
	var groupOrder []string
	var buckets map[string][]groupedAttr
	for _, item := range items {
		if len(item.groups) == 0 {
			out = append(out, item.attr)
			continue
		}
		head := item.groups[0]
		if buckets == nil {
			buckets = make(map[string][]groupedAttr)
		}
		if _, seen := buckets[head]; !seen {
			groupOrder = append(groupOrder, head)
		}
		buckets[head] = append(buckets[head], groupedAttr{groups: item.groups[1:], attr: item.attr})
	}
	for _, groupName := range groupOrder {
		children := buildGroupTree(buckets[groupName])
		if len(children) > 0 {
			out = append(out, slog.Attr{Key: groupName, Value: slog.GroupValue(children...)})
		}
	}
	return out
}
