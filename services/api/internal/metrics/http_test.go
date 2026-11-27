package metrics

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestHTTPRecordsRouteTemplateAndStatusClass(t *testing.T) {
	r := newTestRegistry()
	router := chi.NewRouter()
	router.Use(r.HTTP)
	router.Get("/v1/things/{id}", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	router.Get("/v1/ok", func(http.ResponseWriter, *http.Request) {})
	for _, path := range []string{"/v1/things/alice", "/v1/things/bob", "/v1/ok", "/scanner/probe"} {
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
	}
	text := scrape(t, r)
	// The concrete id never becomes a label; two requests share one series.
	expectLine(t, text, `exec_api_http_requests_total{route="/v1/things/{id}",status_class="4xx"} 2`)
	expectLine(t, text, `exec_api_http_requests_total{route="/v1/ok",status_class="2xx"} 1`)
	expectLine(t, text, `exec_api_http_requests_total{route="/unmatched",status_class="4xx"} 1`)
	expectLine(t, text, `exec_api_http_in_flight_requests 0`)
}

func TestHTTPCountsAPanicAndRepanics(t *testing.T) {
	r := newTestRegistry()
	router := chi.NewRouter()
	router.Use(r.HTTP)
	router.Get("/boom", func(http.ResponseWriter, *http.Request) { panic("secret detail") })
	func() {
		defer func() {
			if recover() == nil {
				t.Fatal("the panic was swallowed; the recovery middleware must still see it")
			}
		}()
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/boom", nil))
	}()
	text := scrape(t, r)
	expectLine(t, text, `exec_api_panics_total 1`)
	expectLine(t, text, `exec_api_http_requests_total{route="/boom",status_class="5xx"} 1`)
	expectLine(t, text, `exec_api_http_in_flight_requests 0`)
}

func TestHTTPDoesNotCountAnAbortAsAPanic(t *testing.T) {
	r := newTestRegistry()
	router := chi.NewRouter()
	router.Use(r.HTTP)
	router.Get("/abort", func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) })
	router.Get("/abort-after-header", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		panic(http.ErrAbortHandler)
	})
	for _, path := range []string{"/abort", "/abort-after-header"} {
		func() {
			defer func() { _ = recover() }()
			router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, path, nil))
		}()
	}
	got := scrape(t, r)
	if strings.Contains(got, "exec_api_panics_total 1") {
		t.Fatalf("an intentional abort was counted as a panic:\n%s", got)
	}
	if strings.Contains(got, `exec_api_http_requests_total{route="/abort",status_class="2xx"}`) {
		t.Fatalf("pre-header abort must not count as 2xx:\n%s", got)
	}
	expectLine(t, got, `exec_api_http_requests_total{route="/abort",status_class="5xx"} 1`)
	expectLine(t, got, `exec_api_http_requests_total{route="/abort-after-header",status_class="2xx"} 1`)
}
