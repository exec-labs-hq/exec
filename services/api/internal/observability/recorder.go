package observability

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	runtimedebug "runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

const (
	queueCapacity    = 256
	segmentMaxBytes  = 1 << 20
	retentionBytes   = 32 << 20
	retentionAge     = 7 * 24 * time.Hour
	flushInterval    = 250 * time.Millisecond
	shutdownDeadline = 2 * time.Second
)

var (
	stackSecretPattern = regexp.MustCompile(`(?i)(authorization|bearer|token|api[_-]?key|secret|password)\s*[:=]\s*[^\s,;]+`)
	stackUserinfoURL   = regexp.MustCompile(`://[^\s/@]+@`)
)

// Config contains the only deployment-specific diagnostics settings.
// An invalid or unwritable directory disables persistence without blocking boot.
type Config struct {
	Directory string
	Build     Build
	Level     string
	Logger    *slog.Logger
	Now       func() time.Time
}

// Recorder has one writer goroutine. Record is non-blocking and safe on every
// HTTP path; all filesystem work, rotation, and retention stay on that owner.
type Recorder struct {
	build     Build
	resource  Resource
	startedAt time.Time
	now       func() time.Time
	level     severity
	logger    *slog.Logger
	queue     chan Event
	done      chan struct{}
	closed    atomic.Bool
	sequence  atomic.Uint64
	dropped   atomic.Uint64
	once      sync.Once
}

type severity uint8

const (
	debug severity = iota
	info
	warn
	errorLevel
	fatal
)

func parseLevel(value string) severity {
	switch value {
	case "debug":
		return debug
	case "warn":
		return warn
	case "error":
		return errorLevel
	case "fatal":
		return fatal
	default:
		return info
	}
}

// New starts a best-effort recorder. A disabled recorder remains safe to call.
func New(config Config) *Recorder {
	if config.Directory == "" {
		config.Directory = defaultDirectory()
	}
	now := config.Now
	if now == nil {
		now = time.Now
	}
	startedAt := now().UTC()
	recorder := &Recorder{
		build: normalizeBuild(config.Build),
		resource: Resource{
			ServiceName:  serviceName,
			Runtime:      "api",
			ProcessEpoch: uuid.NewString(),
			PID:          os.Getpid(), ParentPID: os.Getppid(),
			ProcessStartedAt: startedAt.Format(time.RFC3339Nano),
		},
		startedAt: startedAt, now: now, level: parseLevel(config.Level), logger: config.Logger,
		// Normal producers occupy at most queueCapacity slots. The reserved
		// slot guarantees lifecycle evidence can still enter during saturation.
		queue: make(chan Event, queueCapacity+1), done: make(chan struct{}),
	}
	if config.Directory == "" {
		close(recorder.done)
		return recorder
	}
	go recorder.run(config.Directory)
	recorder.enqueueForced(recorder.lifecycle("started", "process_started"))
	return recorder
}

func defaultDirectory() string {
	cacheDirectory, err := os.UserCacheDir()
	if err != nil {
		return ""
	}
	return filepath.Join(cacheDirectory, "exec", "diagnostics", "service")
}

func normalizeBuild(build Build) Build {
	if build.AppVersion == "" {
		build.AppVersion = "unknown"
	}
	if build.CommitSHA == "" {
		build.CommitSHA = "unknown"
	}
	if build.Channel == "" {
		build.Channel = "service"
	}
	if build.OS == "" {
		build.OS = runtime.GOOS
	}
	if build.OSVersion == "" {
		build.OSVersion = "unknown"
	}
	if build.Arch == "" {
		build.Arch = runtime.GOARCH
	}
	return build
}

// RecordAdmission records wire admission before dispatch. Unsafe route strings
// are rejected rather than copied into an operational artifact.
func (r *Recorder) RecordAdmission(requestID, traceparent, route, method string, ctx context.Context) {
	safeRoute, err := validateRoute(route)
	if err != nil || method == "" {
		return
	}
	r.enqueue(requestAdmittedEvent{
		Base: r.base("info", requestID, traceparent, ctx), Kind: "request.admitted",
		Attributes: requestAdmittedAttributes{Route: safeRoute, Method: method},
	})
}

// RecordCompletion records the terminal HTTP result. Error is a classification,
// never an error string, so it cannot leak request or provider details.
func (r *Recorder) RecordCompletion(requestID, traceparent, route, method string, status int, duration time.Duration, ctx context.Context) {
	safeRoute, err := validateRoute(route)
	if err != nil || method == "" || status < 100 || status > 599 {
		return
	}
	if r.logger != nil && httpMethod.MatchString(method) {
		// The terminal line is intentionally stricter than the persisted event.
		// It may carry only already-validated protocol metadata, never identity,
		// headers, a concrete URL, or request/response content.
		r.logger.DebugContext(ctx, "http request completed",
			"method", method,
			"route", safeRoute,
			"status", status,
			"duration_ms", duration.Milliseconds(),
		)
	}
	outcome, level := "ok", "info"
	if status >= 400 {
		outcome, level = "error", "warn"
	}
	r.enqueue(requestCompletedEvent{
		Base: r.base(level, requestID, traceparent, ctx), Kind: "request.completed",
		Attributes: requestCompletedAttributes{
			Route: safeRoute, Method: method, StatusCode: status,
			DurationMS: duration.Milliseconds(), Outcome: outcome,
		},
	})
}

// RecordRecoveredPanic persists only the panic's concrete type and a bounded,
// redacted stack. It never accepts the recovered value because panic payloads
// commonly contain request data or provider errors.
func (r *Recorder) RecordRecoveredPanic(requestID, traceparent, route string, recovered any, ctx context.Context) {
	safeRoute, err := validateRoute(route)
	if err != nil {
		return
	}
	panicType := fmt.Sprintf("%T", recovered)
	if len(panicType) > 128 {
		panicType = panicType[:128]
	}
	r.enqueue(apiPanicEvent{
		Base: r.base("error", requestID, traceparent, ctx), Kind: "api.panic",
		Attributes: apiPanicAttributes{Route: safeRoute, PanicType: panicType, Stack: redactStack(runtimedebug.Stack())},
	})
}

func redactStack(stack []byte) string {
	const capBytes = 32 << 10
	value := string(stack)
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		value = strings.ReplaceAll(value, home, "~")
	}
	value = stackSecretPattern.ReplaceAllString(value, "$1=[REDACTED]")
	value = stackUserinfoURL.ReplaceAllString(value, "://[REDACTED]@")
	if len(value) <= capBytes {
		return value
	}
	limit := capBytes
	for limit > 0 && !utf8.ValidString(value[:limit]) {
		limit--
	}
	return value[:limit]
}

func (r *Recorder) base(level, requestID, traceparent string, ctx context.Context) Base {
	now := r.now().UTC()
	return Base{
		SchemaVersion: schemaVersion, Severity: level,
		OccurredAtMS: now.UnixMilli(), MonotonicMS: now.Sub(r.startedAt).Milliseconds(),
		Sequence: r.sequence.Add(1), Build: r.build, Resource: r.resource,
		Correlation: correlation(ctx, requestID, traceparent),
	}
}

func (r *Recorder) enqueue(event Event) {
	r.enqueueWithForce(event, false)
}

func (r *Recorder) enqueueForced(event Event) {
	r.enqueueWithForce(event, true)
}

func (r *Recorder) enqueueWithForce(event Event, force bool) {
	if !force && (r.closed.Load() || !r.enabled(event)) {
		return
	}
	if force {
		select {
		case r.queue <- event:
		default:
			r.dropped.Add(1)
		}
		return
	}
	select {
	case r.queue <- event:
	default:
		r.dropped.Add(1)
	}
}

func (r *Recorder) lifecycle(state, reasonCode string) Event {
	return recorderLifecycleEvent{
		Base: r.base("info", "", "", context.Background()), Kind: "recorder.lifecycle",
		Attributes: recorderLifecycleAttributes{State: state, ReasonCode: reasonCode},
	}
}

func (r *Recorder) enabled(event Event) bool {
	var level severity
	switch typed := event.(type) {
	case requestAdmittedEvent:
		level = parseLevel(typed.Severity)
	case requestCompletedEvent:
		level = parseLevel(typed.Severity)
	case recorderLifecycleEvent:
		level = parseLevel(typed.Severity)
	case apiPanicEvent:
		level = parseLevel(typed.Severity)
	default:
		return false
	}
	return level >= r.level
}

// Close drains for a bounded interval. A disk failure and a shutdown race are
// diagnostics concerns, never a reason to delay API process termination.
func (r *Recorder) Close() {
	r.once.Do(func() {
		r.closed.Store(true)
		r.enqueueForced(r.lifecycle("shutdown", "process_stopping"))
		select {
		case <-r.done:
			return
		default:
		}
		deadline := time.NewTimer(shutdownDeadline)
		defer deadline.Stop()
		select {
		case r.queue <- nil:
		case <-r.done:
		case <-deadline.C:
		}
		select {
		case <-r.done:
		case <-deadline.C:
		}
	})
}

func (r *Recorder) run(directory string) {
	defer close(r.done)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return
	}
	_ = os.Chmod(directory, 0o700)
	if err := prune(directory, r.now()); err != nil {
		return
	}
	file, size, err := openSegment(directory, r.resource.ProcessEpoch)
	if err != nil {
		return
	}
	defer func() { _ = file.Close() }()
	writer := bufio.NewWriterSize(file, 64<<10)
	ticker := time.NewTicker(flushInterval)
	defer ticker.Stop()
	for {
		select {
		case event := <-r.queue:
			if event == nil {
				_ = writer.Flush()
				return
			}
			dropped := r.dropped.Load()
			line, err := json.Marshal(event.withDropped(dropped))
			if err != nil || len(line)+1 > segmentMaxBytes {
				r.dropped.Add(1)
				continue
			}
			if size+int64(len(line)+1) > segmentMaxBytes {
				if err := writer.Flush(); err != nil {
					r.dropped.Add(1)
					continue
				}
				_ = file.Close()
				file, size, err = openSegment(directory, r.resource.ProcessEpoch)
				if err != nil {
					r.dropped.Add(1)
					continue
				}
				writer = bufio.NewWriterSize(file, 64<<10)
				_ = prune(directory, r.now())
				r.enqueueForced(r.lifecycle("rotated", "segment_rotated"))
			}
			if _, err := writer.Write(line); err != nil {
				r.dropped.Add(1)
				continue
			}
			if err := writer.WriteByte('\n'); err != nil {
				r.dropped.Add(1)
				continue
			}
			// Acknowledge a drop only after its replacement record has crossed the
			// buffered writer boundary. The owner is off the request path, so this
			// bounded syscall protects incident accounting without UI latency.
			if err := writer.Flush(); err != nil {
				r.dropped.Add(1)
				continue
			}
			if dropped > 0 {
				// A concurrent producer may have observed another drop after the
				// snapshot. Only clear the counter when it is unchanged, otherwise
				// retain it for a later record rather than undercounting evidence.
				r.dropped.CompareAndSwap(dropped, 0)
			}
			size += int64(len(line) + 1)
		case <-ticker.C:
			if err := writer.Flush(); err != nil {
				r.dropped.Add(1)
			}
		}
	}
}

func openSegment(directory, epoch string) (*os.File, int64, error) {
	name := fmt.Sprintf("events-%s-%d.jsonl", epoch, time.Now().UnixNano())
	path := filepath.Join(directory, name)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, 0, err
	}
	return file, 0, nil
}

func prune(directory string, now time.Time) error {
	entries, err := os.ReadDir(directory)
	if err != nil {
		return err
	}
	type candidate struct {
		path     string
		modified time.Time
		size     int64
	}
	files := make([]candidate, 0, len(entries))
	var total int64
	for _, entry := range entries {
		if entry.IsDir() || filepath.Ext(entry.Name()) != ".jsonl" {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		path := filepath.Join(directory, entry.Name())
		if now.Sub(info.ModTime()) > retentionAge {
			_ = os.Remove(path)
			continue
		}
		files = append(files, candidate{path, info.ModTime(), info.Size()})
		total += info.Size()
	}
	for total > retentionBytes && len(files) > 0 {
		oldest := 0
		for index := range files[1:] {
			if files[index+1].modified.Before(files[oldest].modified) {
				oldest = index + 1
			}
		}
		if err := os.Remove(files[oldest].path); err == nil {
			total -= files[oldest].size
		}
		files = append(files[:oldest], files[oldest+1:]...)
	}
	return nil
}
