package http

import (
	"bufio"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/exec/api/internal/auth"
	"github.com/exec/api/internal/http/handlers"
	"github.com/exec/api/internal/inference"
)

type captureRecorder struct{ records []inference.UsageRecord }

func (r *captureRecorder) Record(v inference.UsageRecord) { r.records = append(r.records, v) }

func TestCompletionRouteRequiresAuthAndStreams(t *testing.T) {
	userID, sessionID := uuid.New(), uuid.New()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Exec-User") != userID.String() || r.Header.Get("X-Request-ID") == "" {
			t.Errorf("missing attribution headers")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintln(w, `data: {"id":"bf_1","choices":[{"delta":{"content":"ok"}}],"extra_fields":{"provider":"anthropic","resolved_model_used":"claude-sonnet-4-6","latency":9}}`)
		fmt.Fprintln(w)
		fmt.Fprintln(w, `data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6,"cost":{"input_tokens_cost":0.00001,"output_tokens_cost":0.00002,"total_cost":0.00003}}}`)
		fmt.Fprintln(w)
		fmt.Fprintln(w, `data: [DONE]`)
	}))
	defer upstream.Close()
	client, err := inference.NewClient(upstream.URL, upstream.Client())
	if err != nil {
		t.Fatal(err)
	}
	recorder := &captureRecorder{}
	tokens := auth.NewAccessTokens(strings.Repeat("s", 32), 15*time.Minute)
	token, _, err := tokens.Issue(userID, sessionID, time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	router := NewRouter(Dependencies{Tokens: tokens, Completions: &handlers.Completions{Client: client, Recorder: recorder}})
	body := `{"provider":"anthropic","model":"claude-sonnet-4-6","system":"s","messages":[{"role":"user","content":"hi"}],"tools":[]}`

	unauth := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/inference/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	router.ServeHTTP(unauth, req)
	if unauth.Code != http.StatusUnauthorized {
		t.Fatalf("unauth status = %d", unauth.Code)
	}

	got := httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/v1/inference/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	router.ServeHTTP(got, req)
	if got.Code != http.StatusOK {
		t.Fatalf("status = %d body=%s", got.Code, got.Body.String())
	}
	if !strings.Contains(got.Body.String(), `"kind":"text","text":"ok"`) || !strings.Contains(got.Body.String(), "event: done") {
		t.Fatalf("stream = %s", got.Body.String())
	}
	if len(recorder.records) != 1 {
		t.Fatalf("records = %d", len(recorder.records))
	}
	r := recorder.records[0]
	if r.UserID != userID || r.SessionID != sessionID || r.Status != "ok" || r.InputTokens != 5 || r.TotalTokens != 6 || r.BifrostRequestID != r.RequestID || r.CostStatus != "final" || r.CostAccuracy != "provider_reported" || r.InputCostUSD != "0.00001" || r.OutputCostUSD != "0.00002" || r.TotalCostUSD != "0.00003" {
		t.Fatalf("record = %#v", r)
	}
}

func TestCompletionCancellationPropagatesToBifrost(t *testing.T) {
	upstreamCanceled := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprintln(w, `data: {"choices":[{"delta":{"content":"first"}}]}`)
		fmt.Fprintln(w)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(upstreamCanceled)
	}))
	defer upstream.Close()
	client, err := inference.NewClient(upstream.URL, upstream.Client())
	if err != nil {
		t.Fatal(err)
	}
	userID, sessionID := uuid.New(), uuid.New()
	tokens := auth.NewAccessTokens(strings.Repeat("s", 32), 15*time.Minute)
	token, _, err := tokens.Issue(userID, sessionID, time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	router := NewRouter(Dependencies{Tokens: tokens, Completions: &handlers.Completions{Client: client}})
	server := httptest.NewServer(router)
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	body := `{"provider":"anthropic","model":"claude-sonnet-4-6","messages":[{"role":"user","content":"hi"}],"tools":[]}`
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server.URL+"/v1/inference/completions", strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	scanner := bufio.NewScanner(resp.Body)
	for scanner.Scan() {
		if strings.Contains(scanner.Text(), `"text":"first"`) {
			break
		}
	}
	cancel()
	_ = resp.Body.Close()
	select {
	case <-upstreamCanceled:
	case <-time.After(2 * time.Second):
		t.Fatal("Bifrost request context was not canceled")
	}
}
