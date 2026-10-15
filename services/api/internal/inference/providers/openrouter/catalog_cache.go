package openrouter

import (
	"context"
	"sync"
	"time"

	"github.com/exec/api/internal/inference"
)

// catalog caches a model list, refreshed by at most one detached fetch at a
// time. Once a list exists it is always served immediately, and refreshed in
// the background when it expires, so a provider outage degrades freshness,
// not availability. Only a cold start waits, and each waiter honors its own
// context.
type catalog = cachedCatalog[inference.Model]

func newCatalog(fetch func(context.Context) ([]inference.Model, error), ttl time.Duration) *catalog {
	return newCachedCatalog(fetch, ttl)
}

type cachedCatalog[T any] struct {
	fetch func(context.Context) ([]T, error)
	ttl   time.Duration
	now   func() time.Time

	mu        sync.Mutex
	models    []T
	err       error // the last failure, served on a cold start until expiresAt
	expiresAt time.Time
	refresh   chan struct{} // closed when the running refresh ends; nil if none
}

func newCachedCatalog[T any](fetch func(context.Context) ([]T, error), ttl time.Duration) *cachedCatalog[T] {
	return &cachedCatalog[T]{fetch: fetch, ttl: ttl, now: time.Now}
}

func (c *cachedCatalog[T]) get(ctx context.Context) ([]T, error) {
	c.mu.Lock()
	fresh := c.now().Before(c.expiresAt)
	models, err := c.models, c.err
	var done <-chan struct{}
	if !fresh {
		done = c.start()
	}
	c.mu.Unlock()
	switch {
	case models != nil:
		return models, nil // fresh, or stale while a refresh runs
	case fresh:
		return nil, err // a cold-start failure, remembered for the backoff
	}
	select {
	case <-done:
	case <-ctx.Done():
		return nil, inference.AsError(ctx.Err())
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.models != nil {
		return c.models, nil
	}
	return nil, c.err
}

// start launches a refresh unless one is running, and returns its done
// channel. c.mu must be held.
func (c *cachedCatalog[T]) start() <-chan struct{} {
	if c.refresh != nil {
		return c.refresh
	}
	done := make(chan struct{})
	c.refresh = done
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), catalogFetchTimeout)
		defer cancel()
		models, err := c.fetch(ctx)
		c.mu.Lock()
		defer c.mu.Unlock()
		if err != nil {
			c.err = err
			c.expiresAt = c.now().Add(catalogFailureBackoff)
		} else {
			if models == nil {
				models = []T{}
			}
			c.models, c.err = models, nil
			c.expiresAt = c.now().Add(c.ttl)
		}
		c.refresh = nil
		close(done)
	}()
	return done
}
