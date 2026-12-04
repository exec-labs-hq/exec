package ossruntime_test

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestOSSProvidersRejectsAnOldPutAfterTheNewerPutAcknowledges(t *testing.T) {
	h := newOSSTestHarness(t, "")
	initialTag := revisionRequest(h.router, http.MethodGet, nil, nil).Header().Get("ETag")
	payload := &delayedProvidersBody{
		Reader:          strings.NewReader(`{"gemini_api_key":"old-gemini","openrouter_api_key":""}`),
		started:         make(chan struct{}),
		continueReading: make(chan struct{}),
	}
	defer payload.release()
	delayedResult := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		delayedResult <- revisionRequest(h.router, http.MethodPut, payload, &initialTag)
	}()
	expectValue(t, payload.started)

	// The newer save is a no-op for the key values, but its acknowledgement
	// still fences an older request that would restore a no-longer-desired key.
	latest := revisionRequest(h.router, http.MethodPut,
		strings.NewReader(`{"gemini_api_key":"","openrouter_api_key":""}`), &initialTag)
	if latest.Code != http.StatusOK {
		t.Fatalf("newer PUT failed: %d", latest.Code)
	}
	latestTag := latest.Header().Get("ETag")
	if initialTag == "" || latestTag == "" || initialTag == latestTag {
		t.Errorf("a no-op save must advance a strong revision: old=%q new=%q", initialTag, latestTag)
	}
	payload.release()
	delayed := expectValue(t, delayedResult)
	if delayed.Code != http.StatusPreconditionFailed {
		t.Errorf("delayed PUT got %d, want 412", delayed.Code)
	}
	snapshot := revisionRequest(h.router, http.MethodGet, nil, nil)
	if snapshot.Header().Get("ETag") != latestTag || !strings.Contains(snapshot.Body.String(), `"gemini_configured":false`) {
		t.Fatalf("the old request overwrote the latest save: status=%s", snapshot.Body.String())
	}
}

func TestOSSProvidersCancelledPutDoesNotMutateOrAdvanceETag(t *testing.T) {
	h := newOSSTestHarness(t, "")
	initialTag := revisionRequest(h.router, http.MethodGet, nil, nil).Header().Get("ETag")
	req := providerRevisionRequest(http.MethodPut,
		strings.NewReader(`{"gemini_api_key":"canceled-save","openrouter_api_key":""}`), &initialTag)
	ctx, cancel := context.WithCancel(req.Context())
	cancel()
	rec := httptest.NewRecorder()
	h.router.ServeHTTP(rec, req.WithContext(ctx))
	if rec.Code != http.StatusRequestTimeout {
		t.Errorf("canceled PUT got %d, want 408", rec.Code)
	}
	snapshot := revisionRequest(h.router, http.MethodGet, nil, nil)
	if initialTag == "" || snapshot.Header().Get("ETag") != initialTag || !strings.Contains(snapshot.Body.String(), `"gemini_configured":false`) {
		t.Fatal("canceled request advanced the revision or enabled Gemini")
	}
}

func TestOSSProvidersETagIsStrongAndScopedToOneRuntime(t *testing.T) {
	h := newOSSTestHarness(t, "")
	initial := revisionRequest(h.router, http.MethodGet, nil, nil).Header().Get("ETag")
	if len(initial) < 3 || initial[0] != '"' || initial[len(initial)-1] != '"' {
		t.Fatalf("expected a strong quoted ETag, got %q", initial)
	}
	newRuntime := newOSSTestHarness(t, "")
	for _, invalid := range []string{"", "*", "W/" + initial, initial + ", " + initial} {
		rec := revisionRequest(h.router, http.MethodPut, strings.NewReader(`{"gemini_api_key":"bad-match"}`), &invalid)
		if rec.Code != http.StatusPreconditionFailed {
			t.Errorf("nonexact precondition %q got %d, want 412", invalid, rec.Code)
		}
	}
	rec := revisionRequest(newRuntime.router, http.MethodPut, strings.NewReader(`{"gemini_api_key":"older-runtime"}`), &initial)
	if rec.Code != http.StatusPreconditionFailed {
		t.Errorf("an ETag from another runtime got %d, want 412", rec.Code)
	}
	// Older desktop clients still send ordinary unconditional PUTs.
	legacy := revisionRequest(h.router, http.MethodPut, strings.NewReader(`{"gemini_api_key":"legacy-save"}`), nil)
	if legacy.Code != http.StatusOK || legacy.Header().Get("ETag") == initial ||
		!strings.Contains(legacy.Body.String(), `"gemini_configured":true`) {
		t.Fatalf("legacy PUT must still apply its update and advance the tag: %d", legacy.Code)
	}
}

type delayedProvidersBody struct {
	io.Reader
	once            sync.Once
	started         chan struct{}
	continueReading chan struct{}
}

func (b *delayedProvidersBody) Read(p []byte) (int, error) {
	b.once.Do(func() {
		close(b.started)
		<-b.continueReading
	})
	return b.Reader.Read(p)
}

func (b *delayedProvidersBody) release() {
	select {
	case <-b.continueReading:
	default:
		close(b.continueReading)
	}
}

func revisionRequest(router http.Handler, method string, body io.Reader, etag *string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, providerRevisionRequest(method, body, etag))
	return rec
}

func providerRevisionRequest(method string, body io.Reader, etag *string) *http.Request {
	req := httptest.NewRequest(method, "http://127.0.0.1:8080/v1/oss/providers", body)
	req.RemoteAddr = "127.0.0.1:12345"
	req.Header.Set("Authorization", "Bearer "+testToken)
	req.Header.Set("Content-Type", "application/json")
	if etag != nil {
		req.Header.Set("If-Match", *etag)
	}
	return req
}
