package openrouter

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"
)

// maxRetryAfter caps a provider backoff hint so a bad header cannot tell
// clients to wait for hours.
const maxRetryAfter = 10 * time.Minute

// responseMeta captures transport facts the SDK's typed errors do not carry,
// currently the Retry-After hint on a failed response. One is created per call.
type responseMeta struct {
	retryAfter time.Duration
}

type metaKey struct{}

func withMeta(ctx context.Context) (context.Context, *responseMeta) {
	meta := &responseMeta{}
	return context.WithValue(ctx, metaKey{}, meta), meta
}

// metaDoer wraps the HTTP client. It stamps app attribution on every request,
// because the SDK's attribution options are never applied to any operation in
// the pinned version, and it records the backoff hint of error responses. SDK
// retries are sequential, so the last response wins.
type metaDoer struct {
	next interface {
		Do(*http.Request) (*http.Response, error)
	}
	referer, title string
}

func (d metaDoer) Do(request *http.Request) (*http.Response, error) {
	if d.referer != "" {
		request.Header.Set("HTTP-Referer", d.referer)
	}
	if d.title != "" {
		request.Header.Set("X-OpenRouter-Title", d.title)
		request.Header.Set("X-Title", d.title) // legacy name, still honored
	}
	response, err := d.next.Do(request)
	if response != nil && response.StatusCode >= http.StatusBadRequest {
		if meta, ok := request.Context().Value(metaKey{}).(*responseMeta); ok {
			meta.retryAfter = parseRetryAfter(response.Header, time.Now())
		}
	}
	return response, err
}

// parseRetryAfter reads retry-after-ms, then Retry-After as seconds or an
// HTTP date. Invalid or negative values yield zero.
func parseRetryAfter(header http.Header, now time.Time) time.Duration {
	var wait time.Duration
	if value := strings.TrimSpace(header.Get("Retry-After-Ms")); value != "" {
		if ms, err := strconv.ParseInt(value, 10, 64); err == nil && ms > 0 {
			wait = boundedDuration(ms, time.Millisecond)
		}
	} else if value := strings.TrimSpace(header.Get("Retry-After")); value != "" {
		if seconds, err := strconv.ParseInt(value, 10, 64); err == nil && seconds > 0 {
			wait = boundedDuration(seconds, time.Second)
		} else if at, err := http.ParseTime(value); err == nil {
			wait = at.Sub(now)
		}
	}
	if wait < 0 {
		return 0
	}
	if wait > maxRetryAfter {
		return maxRetryAfter
	}
	return wait
}

// boundedDuration multiplies without overflowing on absurd header values.
func boundedDuration(count int64, unit time.Duration) time.Duration {
	if count > int64(maxRetryAfter/unit) {
		return maxRetryAfter
	}
	return time.Duration(count) * unit
}
