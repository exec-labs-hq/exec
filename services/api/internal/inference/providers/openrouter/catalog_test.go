package openrouter

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
)

// fakeFetch is a controllable catalog fetch: each call blocks until released.
type fakeFetch struct {
	calls   atomic.Int32
	release chan result
	ctxs    chan context.Context
}

type result struct {
	models []inference.Model
	err    error
}

func newFakeFetch() *fakeFetch {
	return &fakeFetch{release: make(chan result), ctxs: make(chan context.Context, 8)}
}

func (f *fakeFetch) fetch(ctx context.Context) ([]inference.Model, error) {
	f.calls.Add(1)
	f.ctxs <- ctx
	r := <-f.release
	return r.models, r.err
}

type clock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *clock) get() time.Time          { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *clock) add(delta time.Duration) { c.mu.Lock(); c.now = c.now.Add(delta); c.mu.Unlock() }

func testCatalog(f *fakeFetch) (*catalog, *clock) {
	cache := newCatalog(f.fetch, time.Minute)
	now := &clock{now: time.Date(2026, 9, 29, 0, 0, 0, 0, time.UTC)}
	cache.now = now.get
	return cache, now
}

func TestCatalogColdStartSharesOneDetachedFetch(t *testing.T) {
	f := newFakeFetch()
	cache, _ := testCatalog(f)
	// A caller that gives up returns promptly, and its cancellation does not
	// reach the shared fetch.
	impatient, cancel := context.WithCancel(context.Background())
	impatientDone := make(chan error, 1)
	go func() { _, err := cache.get(impatient); impatientDone <- err }()
	fetchCtx := <-f.ctxs
	cancel()
	if err := <-impatientDone; inference.AsError(err).Kind != inference.KindCanceled {
		t.Fatalf("impatient caller = %v, want canceled", err)
	}
	if fetchCtx.Err() != nil {
		t.Fatal("a caller's cancellation reached the shared fetch")
	}
	// Waiters join the running fetch instead of starting their own.
	var wg sync.WaitGroup
	for range 5 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if models, err := cache.get(context.Background()); err != nil || len(models) != 1 {
				t.Errorf("waiter = %v, %v", models, err)
			}
		}()
	}
	time.Sleep(20 * time.Millisecond)
	f.release <- result{models: []inference.Model{{ID: "a"}}}
	wg.Wait()
	if n := f.calls.Load(); n != 1 {
		t.Fatalf("fetches = %d, want 1 shared fetch", n)
	}
}

func TestCatalogServesStaleWhileRefreshing(t *testing.T) {
	f := newFakeFetch()
	cache, now := testCatalog(f)
	go func() { f.release <- result{models: []inference.Model{{ID: "a"}}} }()
	if _, err := cache.get(context.Background()); err != nil {
		t.Fatal(err)
	}
	<-f.ctxs
	now.add(2 * time.Minute)
	// Expired: served at once from the stale list, even while the refresh is
	// stuck upstream, and even with an already-expired caller deadline.
	expired, cancel := context.WithTimeout(context.Background(), 0)
	defer cancel()
	for range 3 {
		if models, err := cache.get(expired); err != nil || models[0].ID != "a" {
			t.Fatalf("stale get = %v, %v", models, err)
		}
	}
	<-f.ctxs
	f.release <- result{err: errors.New("upstream down")}
	waitFor(t, func() bool { cache.mu.Lock(); defer cache.mu.Unlock(); return cache.refresh == nil })
	if models, err := cache.get(context.Background()); err != nil || models[0].ID != "a" || f.calls.Load() != 2 {
		t.Fatalf("after a failed refresh the stale list is served without refetching: %v %v calls=%d", models, err, f.calls.Load())
	}
}

func TestCatalogColdFailureIsRememberedBriefly(t *testing.T) {
	f := newFakeFetch()
	cache, now := testCatalog(f)
	go func() { f.release <- result{err: &inference.Error{Kind: inference.KindUpstreamBusy}} }()
	if _, err := cache.get(context.Background()); inference.AsError(err).Kind != inference.KindUpstreamBusy {
		t.Fatalf("cold failure = %v", err)
	}
	if _, err := cache.get(context.Background()); inference.AsError(err).Kind != inference.KindUpstreamBusy || f.calls.Load() != 1 {
		t.Fatalf("a remembered failure must not refetch: %v calls=%d", err, f.calls.Load())
	}
	now.add(catalogFailureBackoff + time.Second)
	go func() { f.release <- result{models: []inference.Model{{ID: "b"}}} }()
	if models, err := cache.get(context.Background()); err != nil || models[0].ID != "b" {
		t.Fatalf("after the backoff = %v, %v", models, err)
	}
}

func waitFor(t *testing.T, done func() bool) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !done() {
		if time.Now().After(deadline) {
			t.Fatal("condition not reached")
		}
		time.Sleep(time.Millisecond)
	}
}

func TestModelsMapsCatalogEntries(t *testing.T) {
	var got capture
	server := fakeOpenRouter(t, &got, "application/json", `{"data":[{"id":"anthropic/claude-haiku-4.5","canonical_slug":"x",
		"name":"Claude Haiku","created":1,"context_length":200000,"architecture":{"modality":"text->text",
		"input_modalities":["text","image"],"output_modalities":["text"]},"pricing":{"prompt":"0.000001","completion":"0.000005"},
		"top_provider":{"is_moderated":false},"per_request_limits":null,"default_parameters":null,
		"supported_parameters":["max_tokens","temperature"],"supported_voices":null,"links":{"details":"x"}}],
		"links":{},"total_count":1}`)
	defer server.Close()
	models, err := testClient(t, server, noRetry).Models(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got.path != "/api/v1/models" || len(models) != 1 {
		t.Fatalf("path=%s models=%+v", got.path, models)
	}
	m := models[0]
	if m.ID != "anthropic/claude-haiku-4.5" || m.ContextLength != 200000 || m.Pricing.Prompt != "0.000001" ||
		len(m.InputModalities) != 2 || len(m.SupportedParameters) != 2 {
		t.Fatalf("model = %+v", m)
	}
}
