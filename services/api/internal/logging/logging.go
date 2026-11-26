// Package logging is the only place the API builds a *slog.Logger.
//
// Every other package receives a logger or uses slog.Default(); none configures
// output. Lines are JSON outside local development so a log pipeline can index
// them, and carry the service, environment, and build on every line.
package logging

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"os"
	"reflect"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgconn"
)

const (
	redacted          = "[REDACTED]"
	truncatedMarker   = "[TRUNCATED]"
	defaultComponent  = "api"
	iso8601Millis     = "2006-01-02T15:04:05.000Z"
	maxStringBytes    = 4096
	maxSanitizeDepth  = 4
	maxSanitizeFields = 32
)

// sensitiveKey matches attribute keys whose values must never be written.
var (
	sensitiveKey    = regexp.MustCompile(`(?i)(authorization|cookie|token|secret|password|api[_-]?key|signature)`)
	userinfoPattern = regexp.MustCompile(`([a-zA-Z][a-zA-Z0-9+.-]*://)[^\s/@]+@`)
)

// Config is the complete deployment-specific logging input.
type Config struct {
	Service string
	Env     string
	Version string
	Commit  string
	Level   string
	// Output defaults to stdout. Tests inject a buffer.
	Output io.Writer
}

// New returns the process logger. An unknown level falls back to info so a
// typo in configuration can never silence production logs.
func New(config Config) *slog.Logger {
	output := config.Output
	if output == nil {
		output = os.Stdout
	}
	var level slog.Level
	if err := level.UnmarshalText([]byte(config.Level)); err != nil {
		level = slog.LevelInfo
	}
	options := &slog.HandlerOptions{Level: level, ReplaceAttr: redact}
	var handler slog.Handler = slog.NewJSONHandler(output, options)
	if config.Env == "development" {
		handler = slog.NewTextHandler(output, options)
	}
	base := handler.WithAttrs([]slog.Attr{
		slog.String("service", config.Service),
		slog.String("env", config.Env),
		slog.String("version", config.Version),
		slog.String("commit", config.Commit),
	})
	return slog.New(contextHandler{base: base, component: defaultComponent})
}

func redact(groups []string, attr slog.Attr) slog.Attr {
	attr.Value = attr.Value.Resolve()
	if len(groups) == 0 {
		if attr.Key == slog.TimeKey && attr.Value.Kind() == slog.KindTime {
			return slog.String(slog.TimeKey, attr.Value.Time().UTC().Format(iso8601Millis))
		}
		if attr.Key == slog.LevelKey {
			return attr
		}
	}
	if isSensitive(attr.Key, groups) {
		return slog.String(attr.Key, redacted)
	}
	switch attr.Value.Kind() {
	case slog.KindString:
		return slog.String(attr.Key, sanitizeString(attr.Value.String()))
	case slog.KindTime:
		return slog.String(attr.Key, attr.Value.Time().UTC().Format(iso8601Millis))
	case slog.KindAny:
		return sanitizeAnyAttr(attr.Key, attr.Value.Any())
	default:
		return attr
	}
}

func isSensitive(key string, groups []string) bool {
	if sensitiveKey.MatchString(key) {
		return true
	}
	for _, group := range groups {
		if sensitiveKey.MatchString(group) {
			return true
		}
	}
	return false
}

func sanitizeString(value string) string {
	if strings.Contains(value, "://") {
		value = userinfoPattern.ReplaceAllString(value, "${1}"+redacted+"@")
	}
	return truncateUTF8(value, maxStringBytes)
}

func truncateUTF8(value string, maxBytes int) string {
	if len(value) <= maxBytes {
		return value
	}
	limit := maxBytes
	for limit > 0 && !utf8.RuneStart(value[limit]) {
		limit--
	}
	for limit > 0 && !utf8.ValidString(value[:limit]) {
		limit--
	}
	return value[:limit]
}

var sqlState = regexp.MustCompile(`^[0-9A-Z]{5}$`)

// ErrorClass reduces an error to an allowlisted classification. Error text is
// never returned because vendor, storage, and OS errors can carry paths,
// identifiers, or user content.
func ErrorClass(err error) string {
	if err == nil {
		return ""
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr != nil {
		return sqlStateClass(pgErr.Code)
	}
	var netErr net.Error
	switch {
	case errors.Is(err, context.Canceled):
		return "canceled"
	case errors.Is(err, context.DeadlineExceeded):
		return "deadline_exceeded"
	case errors.Is(err, fs.ErrNotExist):
		return "not_found"
	case errors.Is(err, fs.ErrPermission):
		return "permission_denied"
	case errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "eof"
	case errors.As(err, &netErr) && netErr.Timeout():
		return "timeout"
	default:
		return "error"
	}
}

// sqlStateClass admits only a well-formed five-character SQLSTATE; the code
// comes from the server, so it is validated rather than trusted.
func sqlStateClass(code string) string {
	if sqlState.MatchString(code) {
		return "sqlstate:" + code
	}
	return "sqlstate:unknown"
}

func sanitizeError(err error) string { return ErrorClass(err) }

func sanitizeAnyAttr(key string, value any) slog.Attr {
	if value == nil {
		return slog.Any(key, nil)
	}
	if err, ok := value.(error); ok {
		return slog.String(key, sanitizeError(err))
	}
	return slog.Any(key, sanitizeValue(reflect.ValueOf(value), 0))
}

func sanitizeValue(rv reflect.Value, depth int) any {
	for hops := 0; rv.IsValid() && (rv.Kind() == reflect.Interface || rv.Kind() == reflect.Pointer); hops++ {
		if rv.IsNil() {
			return nil
		}
		if rv.CanInterface() {
			if err, ok := rv.Interface().(error); ok {
				return sanitizeError(err)
			}
		}
		if hops >= maxSanitizeDepth {
			return truncatedMarker
		}
		rv = rv.Elem()
	}
	if !rv.IsValid() {
		return nil
	}
	if rv.CanInterface() {
		if err, ok := rv.Interface().(error); ok {
			return sanitizeError(err)
		}
		if t, ok := rv.Interface().(time.Time); ok {
			return t.UTC().Format(iso8601Millis)
		}
		if pgErr, ok := rv.Interface().(pgconn.PgError); ok {
			return sqlStateClass(pgErr.Code)
		}
	}
	switch rv.Kind() {
	case reflect.String:
		return sanitizeString(rv.String())
	case reflect.Bool:
		return rv.Bool()
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return rv.Int()
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr:
		return rv.Uint()
	case reflect.Float32, reflect.Float64:
		return rv.Float()
	case reflect.Slice, reflect.Array:
		if rv.Kind() == reflect.Slice && rv.Type().Elem().Kind() == reflect.Uint8 {
			return sanitizeString(string(rv.Bytes()))
		}
		if depth >= maxSanitizeDepth {
			return truncatedMarker
		}
		n := min(rv.Len(), maxSanitizeFields)
		out := make([]any, n)
		for i := range n {
			out[i] = sanitizeValue(rv.Index(i), depth+1)
		}
		return out
	case reflect.Map:
		if rv.IsNil() {
			return nil
		}
		if depth >= maxSanitizeDepth {
			return truncatedMarker
		}
		out := make(map[string]any, min(rv.Len(), maxSanitizeFields))
		iter := rv.MapRange()
		for count := 0; iter.Next() && count < maxSanitizeFields; count++ {
			key := mapKeyString(iter.Key())
			if sensitiveKey.MatchString(key) {
				out[key] = redacted
			} else {
				out[key] = sanitizeValue(iter.Value(), depth+1)
			}
		}
		return out
	case reflect.Struct:
		if depth >= maxSanitizeDepth {
			return truncatedMarker
		}
		t := rv.Type()
		out := make(map[string]any, min(t.NumField(), maxSanitizeFields))
		for i := 0; i < t.NumField() && len(out) < maxSanitizeFields; i++ {
			field := t.Field(i)
			if !field.IsExported() {
				continue
			}
			tag := field.Tag.Get("json")
			if tag == "-" {
				continue
			}
			name := field.Name
			if tagName, _, _ := strings.Cut(tag, ","); tagName != "" {
				name = tagName
			}
			if sensitiveKey.MatchString(field.Name) || sensitiveKey.MatchString(name) {
				out[name] = redacted
			} else {
				out[name] = sanitizeValue(rv.Field(i), depth+1)
			}
		}
		return out
	default:
		return nil
	}
}

func mapKeyString(rv reflect.Value) string {
	if rv.Kind() == reflect.String {
		return rv.String()
	}
	if rv.CanInterface() {
		return fmt.Sprint(rv.Interface())
	}
	return rv.String()
}
