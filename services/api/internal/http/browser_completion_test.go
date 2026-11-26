package http

import (
	"bytes"
	"io"
	"log/slog"
	nethttp "net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var completionCases = []struct{ path, file, contentType string }{
	{"/auth/continue", "index.html", "text/html; charset=utf-8"},
	{"/auth/exec.css", "exec.css", "text/css; charset=utf-8"},
	{"/auth/exec-icon.png", "exec-icon.png", "image/png"},
	{"/auth/exec-wordmark.png", "exec-wordmark.png", "image/png"},
}

func TestBrowserCompletionPublicAssetsAndHead(t *testing.T) {
	var authenticated atomic.Int32
	auth := func(nethttp.Handler) nethttp.Handler {
		return nethttp.HandlerFunc(func(w nethttp.ResponseWriter, _ *nethttp.Request) {
			authenticated.Add(1)
			w.WriteHeader(nethttp.StatusUnauthorized)
		})
	}
	for _, dependencies := range [][]Dependencies{nil, {{}}, {{Authenticate: auth}}} {
		server := httptest.NewServer(NewRouter(dependencies...))
		for _, asset := range completionCases {
			for _, method := range []string{nethttp.MethodGet, nethttp.MethodHead} {
				request, err := nethttp.NewRequest(method, server.URL+asset.path, nil)
				if err != nil {
					t.Fatal(err)
				}
				request.Header.Set("X-Account", "untrusted-fixture-account")
				response, err := server.Client().Do(request)
				if err != nil {
					t.Fatal(err)
				}
				body, err := io.ReadAll(response.Body)
				response.Body.Close()
				if err != nil {
					t.Fatal(err)
				}
				if response.StatusCode != nethttp.StatusOK {
					server.Close()
					t.Fatalf("%s %s: status %d, want 200", method, asset.path, response.StatusCode)
				}
				want, err := os.ReadFile("auth-completion/" + asset.file)
				if err != nil {
					t.Fatal(err)
				}
				if len(want) == 0 || len(want) > 64<<10 {
					t.Fatalf("asset size %d", len(want))
				}
				if response.ContentLength != int64(len(want)) {
					t.Fatal("incorrect content length")
				}
				if response.Header.Get("Content-Type") != asset.contentType {
					t.Fatal("incorrect content type")
				}
				if response.Header.Get("Cache-Control") != "no-store" || response.Header.Get("Referrer-Policy") != "no-referrer" || response.Header.Get("X-Content-Type-Options") != "nosniff" {
					t.Fatal("missing safety headers")
				}
				csp := response.Header.Get("Content-Security-Policy")
				for _, rule := range []string{"default-src 'none'", "style-src 'self'", "img-src 'self'", "script-src 'none'", "connect-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"} {
					if !strings.Contains(csp, rule) {
						t.Fatalf("missing CSP rule %q", rule)
					}
				}
				if len(response.Cookies()) != 0 {
					t.Fatal("static page set a cookie")
				}
				if method == nethttp.MethodHead && len(body) != 0 {
					t.Fatal("HEAD returned a body")
				}
				if method == nethttp.MethodGet && !bytes.Equal(body, want) {
					t.Fatal("asset bytes changed")
				}
				if asset.file == "index.html" && method == nethttp.MethodGet {
					for _, text := range []string{
						"You're signed in", "Exec is ready in the desktop app. You can close this tab.",
						`href="exec://auth/continue"`, `href="/auth/exec-icon.png"`,
						`class="brand-mark" src="/auth/exec-icon.png"`, `class="wordmark"><img src="/auth/exec-wordmark.png"`,
					} {
						if !bytes.Contains(body, []byte(text)) {
							t.Fatalf("missing fixed page content %q", text)
						}
					}
					for _, forbidden := range []string{"<script", "onclick", "auth/callback", "untrusted-fixture-account", "__clerk", "Bearer"} {
						if bytes.Contains(body, []byte(forbidden)) {
							t.Fatal("dynamic/auth content in static page")
						}
					}
				}
			}
		}
		server.Close()
	}
	if authenticated.Load() != 0 {
		t.Fatal("public page entered authentication")
	}
}

func TestBrowserCompletionRefusesQueriesBodiesAndMethods(t *testing.T) {
	server := httptest.NewServer(NewRouter())
	defer server.Close()
	for _, asset := range completionCases {
		for _, input := range []struct {
			method, suffix, body string
			status               int
		}{
			{nethttp.MethodGet, "?", "", nethttp.StatusBadRequest},
			{nethttp.MethodGet, "?state=untrusted-fixture", "", nethttp.StatusBadRequest},
			{nethttp.MethodGet, "", "untrusted-fixture", nethttp.StatusBadRequest},
			{nethttp.MethodHead, "?state=untrusted-fixture", "", nethttp.StatusBadRequest},
			{nethttp.MethodPost, "", "untrusted-fixture", nethttp.StatusMethodNotAllowed},
			{nethttp.MethodPut, "", "", nethttp.StatusMethodNotAllowed},
			{nethttp.MethodOptions, "", "", nethttp.StatusMethodNotAllowed},
		} {
			request, err := nethttp.NewRequest(input.method, server.URL+asset.path+input.suffix, strings.NewReader(input.body))
			if err != nil {
				t.Fatal(err)
			}
			response, err := server.Client().Do(request)
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(response.Body)
			response.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			if response.StatusCode != input.status {
				t.Fatalf("%s %s: status %d, want %d", input.method, asset.path+input.suffix, response.StatusCode, input.status)
			}
			if len(body) != 0 || len(response.Cookies()) != 0 {
				t.Fatal("refusal reflected content or set cookie")
			}
			if input.status == nethttp.StatusMethodNotAllowed && response.Header.Get("Allow") != "GET, HEAD" {
				t.Fatal("missing exact allowed methods")
			}
		}
	}
	for _, path := range []string{"/auth/continue/", "/auth/continue.js", "/auth/callback", "/auth/%63ontinue", "/auth/exec.css/extra"} {
		response, err := server.Client().Get(server.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		if response.StatusCode != nethttp.StatusNotFound {
			t.Fatalf("unregistered path status %d", response.StatusCode)
		}
	}
}

func TestBrowserCompletionUnsupportedDeadlineFailsClosed(t *testing.T) {
	var logBuf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logBuf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	response := httptest.NewRecorder()
	NewRouter().ServeHTTP(response, httptest.NewRequest(nethttp.MethodGet, "/auth/continue", nil))
	if response.Code != nethttp.StatusServiceUnavailable || response.Body.Len() != 0 {
		t.Fatalf("unsupported writer: status %d, bytes %d", response.Code, response.Body.Len())
	}
	if !strings.Contains(logBuf.String(), "browser completion write deadline unsupported") {
		t.Fatalf("missing 503 deadline error log: %s", logBuf.String())
	}
}

type completionDeadlineWriter struct {
	nethttp.ResponseWriter
	deadlines           []time.Time
	flushedWithDeadline bool
}

func (w *completionDeadlineWriter) SetWriteDeadline(deadline time.Time) error {
	w.deadlines = append(w.deadlines, deadline)
	return nethttp.NewResponseController(w.ResponseWriter).SetWriteDeadline(deadline)
}
func (w *completionDeadlineWriter) Flush() {
	w.flushedWithDeadline = len(w.deadlines) > 0 && !w.deadlines[len(w.deadlines)-1].IsZero()
	_ = nethttp.NewResponseController(w.ResponseWriter).Flush()
}
func (w *completionDeadlineWriter) Unwrap() nethttp.ResponseWriter { return w.ResponseWriter }

func TestBrowserCompletionBoundsRealServerWriteIncludingFlush(t *testing.T) {
	observed := make(chan *completionDeadlineWriter, 1)
	router := NewRouter()
	server := httptest.NewServer(nethttp.HandlerFunc(func(w nethttp.ResponseWriter, r *nethttp.Request) {
		writer := &completionDeadlineWriter{ResponseWriter: w}
		router.ServeHTTP(writer, r)
		observed <- writer
	}))
	defer server.Close()
	started := time.Now()
	response, err := server.Client().Get(server.URL + "/auth/continue")
	if err != nil {
		t.Fatal(err)
	}
	io.Copy(io.Discard, response.Body)
	response.Body.Close()
	writer := <-observed
	if response.StatusCode != nethttp.StatusOK {
		t.Fatalf("status %d", response.StatusCode)
	}
	if len(writer.deadlines) != 2 || writer.deadlines[0].IsZero() || !writer.deadlines[1].IsZero() {
		t.Fatal("write deadline was not installed and cleared")
	}
	budget := writer.deadlines[0].Sub(started)
	if budget <= 0 || budget > 6*time.Second {
		t.Fatalf("unbounded write budget %v", budget)
	}
	if !writer.flushedWithDeadline {
		t.Fatal("response flush occurred without the deadline")
	}
}
