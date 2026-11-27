package handlers

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/exec/api/internal/appactivity"
	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/logging"
	"github.com/exec/api/internal/metrics"
)

const (
	maxMetricsBody = 64 << 10
	// ingestInterval is the least time between one person's batches. The desktop
	// flushes about once a minute, so this refuses a flood without ever refusing a
	// well-behaved install, which keeps its delta and retries.
	ingestInterval = 10 * time.Second
	// maxTrackedUsers bounds the limiter's memory; past it, expired entries are dropped.
	maxTrackedUsers       = 10_000
	activityRecordTimeout = 3 * time.Second
)

// ActivityRecorder persists who was active and which surfaces they used.
type ActivityRecorder interface {
	Record(ctx context.Context, activity appactivity.Activity) error
}

// MetricsIngest accepts desktop metric batches.
type MetricsIngest struct {
	Metrics  *metrics.Registry
	Activity ActivityRecorder

	mu    sync.Mutex
	last  map[string]time.Time
	order []admitEntry
	head  int
	now   func() time.Time
}

type admitEntry struct {
	userID string
	at     time.Time
}

type metricsIngestRequest struct {
	metrics.Batch
	InstallID  string `json:"install_id"`
	AppVersion string `json:"app_version"`
	OS         string `json:"os"`
}

// Handle merges one batch of desktop deltas into the fleet metrics and records
// the person's activity for the day.
//
// Merging is the point of no return: the desktop discards a batch once it gets
// a 2xx, and re-sends it after any other answer. So nothing after the merge may
// fail the request. Activity is a best-effort record that the next batch of the
// day repairs, and failing the request over it would make the desktop re-send
// deltas that were already counted.
func (h *MetricsIngest) Handle(w http.ResponseWriter, r *http.Request) {
	auth, ok := authmw.Auth(r)
	if !ok {
		writeError(w, r, http.StatusUnauthorized, "unauthorized", "Authentication is required.")
		return
	}
	if wait := h.retryAfter(auth.UserID); wait > 0 {
		writeRateLimited(w, r, wait)
		return
	}
	var request metricsIngestRequest
	if err := decodeJSONLimit(w, r, &request, maxMetricsBody); err != nil {
		h.refuse(w, r)
		return
	}
	activity := appactivity.Activity{
		UserID: auth.UserID, OrganizationID: auth.ActiveOrganizationID,
		InstallID: request.InstallID, AppVersion: request.AppVersion, OS: request.OS,
	}
	if activity.Validate() != nil {
		h.refuse(w, r)
		return
	}
	if request.Validate() != nil {
		_, _ = h.Metrics.Ingest(request.Batch)
		h.refuse(w, r)
		return
	}
	if wait := h.admit(auth.UserID); wait > 0 {
		writeRateLimited(w, r, wait)
		return
	}
	accepted, err := h.Metrics.Ingest(request.Batch)
	if err != nil {
		h.refuse(w, r)
		return
	}
	h.Metrics.Inc(metrics.APIMetricsIngestBatchesTotal, metrics.Labels{"result": "accepted"})
	activity.Features = featuresUsed(accepted)
	if h.Activity != nil {
		actCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), activityRecordTimeout)
		defer cancel()
		if err := h.Activity.Record(actCtx, activity); err != nil {
			slog.WarnContext(r.Context(), "app activity not recorded", "error", logging.ErrorClass(err))
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeRateLimited(w http.ResponseWriter, r *http.Request, wait time.Duration) {
	w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
	writeError(w, r, http.StatusTooManyRequests, "rate_limited", "Too many requests. Try again shortly.")
}

func (h *MetricsIngest) refuse(w http.ResponseWriter, r *http.Request) {
	h.Metrics.Inc(metrics.APIMetricsIngestBatchesTotal, metrics.Labels{"result": "rejected"})
	writeError(w, r, http.StatusBadRequest, "invalid_request", "Metrics data is invalid.")
}

// featuresUsed lists the distinct surfaces named by accepted feature samples.
func featuresUsed(accepted []metrics.Sample) []string {
	seen := map[string]bool{}
	var features []string
	for _, sample := range accepted {
		if sample.Name != string(metrics.UIFeatureUsedTotal) {
			continue
		}
		if feature := sample.Labels["feature"]; !seen[feature] {
			seen[feature] = true
			features = append(features, feature)
		}
	}
	return features
}

// retryAfter checks whether userID is currently within ingestInterval without consuming a slot.
func (h *MetricsIngest) retryAfter(userID string) time.Duration {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.currentTime()
	if previous, seen := h.last[userID]; seen && now.Sub(previous) < ingestInterval {
		return ingestInterval - now.Sub(previous)
	}
	return 0
}

// admit returns zero when the person may send now, and otherwise how long to wait.
// Expiry and bounded eviction run in amortized O(1) via the FIFO admission queue.
func (h *MetricsIngest) admit(userID string) time.Duration {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.currentTime()
	if h.last == nil {
		h.last = map[string]time.Time{}
	}
	for h.head < len(h.order) && now.Sub(h.order[h.head].at) >= ingestInterval {
		h.popOldest()
	}
	if previous, seen := h.last[userID]; seen && now.Sub(previous) < ingestInterval {
		return ingestInterval - now.Sub(previous)
	}
	if _, exists := h.last[userID]; !exists {
		for len(h.last) >= maxTrackedUsers && h.head < len(h.order) {
			h.popOldest()
		}
		for len(h.last) >= maxTrackedUsers {
			for id := range h.last {
				delete(h.last, id)
				break
			}
		}
	}
	h.last[userID] = now
	h.order = append(h.order, admitEntry{userID: userID, at: now})
	if h.head >= 64 && h.head*2 >= len(h.order) {
		n := copy(h.order, h.order[h.head:])
		clear(h.order[n:])
		h.order = h.order[:n]
		h.head = 0
	}
	return 0
}

func (h *MetricsIngest) popOldest() {
	oldest := h.order[h.head]
	h.order[h.head] = admitEntry{}
	h.head++
	if lastAt, ok := h.last[oldest.userID]; ok && !lastAt.After(oldest.at) {
		delete(h.last, oldest.userID)
	}
}

func (h *MetricsIngest) currentTime() time.Time {
	if h.now == nil {
		return time.Now()
	}
	return h.now()
}
