package openrouter

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/exec/api/internal/inference"
)

// capture records the last request a fake OpenRouter received.
type capture struct {
	path, auth, referer, title, accept string
	body                               map[string]any
	raw                                string
}

func fakeOpenRouter(t *testing.T, got *capture, contentType, response string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got.path, got.auth, got.accept = r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("Accept")
		got.referer, got.title = r.Header.Get("HTTP-Referer"), r.Header.Get("X-OpenRouter-Title")
		raw, _ := io.ReadAll(r.Body)
		got.raw = string(raw)
		got.body = map[string]any{}
		_ = json.Unmarshal(raw, &got.body)
		w.Header().Set("Content-Type", contentType)
		_, _ = io.WriteString(w, response)
	}))
}

var chatHello = inference.ChatRequest{Model: "m", Messages: []inference.Message{{Role: inference.RoleUser, Content: "hi"}}}

func TestDecideWireFormat(t *testing.T) {
	var got capture
	server := fakeOpenRouter(t, &got, "application/json", `{"id":"gen-dec-1","model":"typesafe/jev-1.13-20260917",
		"provider":"TypeSafe","usage":{"input_tokens":476,"output_tokens":70,"cost":0.000019992},
		"answers":{"is_bug":{"type":"noul","noul":0.96},
		"team":{"type":"choice","choice":"payments","confidence":0.75,"probabilities":{"payments":0.84,"frontend":0.16}},
		"urgency":{"type":"score","score":1.99,"confidence":0.99,"probabilities":{"0":0,"1":0.01,"2":0.99},"legend":{"0":"later","2":"now"}}}}`)
	defer server.Close()

	response, err := testClient(t, server, noRetry).Decide(context.Background(), inference.DecisionRequest{
		Model: "typesafe/jev-1.13",
		State: inference.Object(map[string]any{"ticket": "blank checkout"}),
		Questions: map[string]inference.Question{
			"is_bug": {Type: inference.QuestionNoul, Instructions: inference.Text("Defect?"),
				Criteria: inference.Criteria{Labels: map[string]inference.Content{"true": inference.Text("broken"), "false": inference.Text("question")}}},
			"team": {Type: inference.QuestionChoice, Instructions: inference.Text("Which team?"),
				Criteria: inference.Criteria{Labels: map[string]inference.Content{"payments": inference.Text("Checkout"), "frontend": {}}}},
			"urgency": {Type: inference.QuestionScore, Instructions: inference.Text("How urgent?"),
				Criteria: inference.Criteria{Levels: []inference.Content{inference.Text("later"), inference.Text("now")}}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.path != "/api/alpha/decisions" || got.auth != "Bearer sk-or-test" || got.referer != "https://exec.test" || got.title != "Exec Test" {
		t.Fatalf("request line/headers = %+v", got)
	}
	questions := got.body["questions"].(map[string]any)
	team := questions["team"].(map[string]any)["criteria"].(map[string]any)
	if got.body["model"] != "typesafe/jev-1.13" || team["payments"] != "Checkout" || team["frontend"] != nil {
		t.Fatalf("body = %v", got.body)
	}
	if levels := questions["urgency"].(map[string]any)["criteria"].([]any); len(levels) != 2 {
		t.Fatalf("score levels = %v", levels)
	}
	if response.ID != "gen-dec-1" || response.Model != "typesafe/jev-1.13-20260917" ||
		response.Usage.Quantity(inference.MeterInputTokens) != 476 || response.Usage.Cost != "0.000019992" {
		t.Fatalf("response = %+v", response)
	}
	var raw map[string]any
	if err := json.Unmarshal(response.Usage.Raw, &raw); err != nil || raw["cost"] != 0.000019992 || raw["input_tokens"] != float64(476) {
		t.Fatalf("raw usage = %s (%v); the provider usage object must be kept verbatim", response.Usage.Raw, err)
	}
	if a := response.Answers["is_bug"]; a.Type != inference.QuestionNoul || *a.Noul != 0.96 {
		t.Fatalf("noul answer = %+v", a)
	}
	if a := response.Answers["team"]; a.Choice != "payments" || *a.Confidence != 0.75 || a.Probabilities["frontend"] != 0.16 {
		t.Fatalf("choice answer = %+v", a)
	}
	if a := response.Answers["urgency"]; *a.Score != 1.99 || len(a.Legend) != 2 {
		t.Fatalf("score answer = %+v", a)
	}
}

func TestChatWireFormat(t *testing.T) {
	var got capture
	server := fakeOpenRouter(t, &got, "application/json", `{"id":"gen-1","object":"chat.completion","created":1,
		"model":"anthropic/claude-haiku-4.5","system_fingerprint":null,
		"choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":"pong"}}],
		"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":13,"cost":0.0001,"is_byok":false,
		"cost_details":{"upstream_inference_cost":null,"upstream_inference_prompt_cost":0.00006,"upstream_inference_completions_cost":0.00004},
		"prompt_tokens_details":{"cached_tokens":4,"audio_tokens":3},"completion_tokens_details":{"reasoning_tokens":1,"audio_tokens":2}}}`)
	defer server.Close()

	response, err := testClient(t, server, noRetry).Chat(context.Background(), inference.ChatRequest{
		Model:     "anthropic/claude-haiku-4.5",
		Fallbacks: []string{"openai/gpt-5-mini"},
		Messages: []inference.Message{
			{Role: inference.RoleSystem, Content: "Be brief."}, {Role: inference.RoleUser, Content: "ping"},
			{Role: inference.RoleAssistant, Content: "…"}, {Role: inference.RoleUser, Content: "again"},
		},
		ResponseFormat: &inference.ResponseFormat{Type: inference.FormatJSONObject},
	})
	if err != nil {
		t.Fatal(err)
	}
	if got.path != "/api/v1/chat/completions" {
		t.Fatalf("path = %s", got.path)
	}
	models, _ := got.body["models"].([]any)
	if len(models) != 2 || models[0] != "anthropic/claude-haiku-4.5" || models[1] != "openai/gpt-5-mini" {
		t.Fatalf("fallback list = %v", got.body["models"])
	}
	for _, absent := range []string{"max_tokens", "temperature", "top_p", "stop"} {
		if _, present := got.body[absent]; present {
			t.Fatalf("unset %s was sent (as %v); providers may reject an explicit null", absent, got.body[absent])
		}
	}
	if messages := got.body["messages"].([]any); len(messages) != 4 || messages[2].(map[string]any)["role"] != "assistant" {
		t.Fatalf("messages = %v", got.body["messages"])
	}
	if format := got.body["response_format"].(map[string]any); format["type"] != "json_object" {
		t.Fatalf("response_format = %v", format)
	}
	u := response.Usage
	want := []inference.Meter{
		{Name: inference.MeterInputTokens, Unit: inference.UnitToken, Quantity: 10, Cost: "0.00006"},
		{Name: inference.MeterOutputTokens, Unit: inference.UnitToken, Quantity: 2, Cost: "0.00004"},
		{Name: inference.MeterCachedReadTokens, Unit: inference.UnitToken, Quantity: 4},
		{Name: inference.MeterInputAudioTokens, Unit: inference.UnitToken, Quantity: 3},
		{Name: inference.MeterReasoningTokens, Unit: inference.UnitToken, Quantity: 1},
		{Name: inference.MeterOutputAudioTokens, Unit: inference.UnitToken, Quantity: 2},
	}
	if response.Message.Content != "pong" || response.FinishReason != "stop" || u.Cost != "0.0001" || !reflect.DeepEqual(u.Meters, want) {
		t.Fatalf("response = %+v meters = %+v", response, u.Meters)
	}
	var raw map[string]any
	if err := json.Unmarshal(u.Raw, &raw); err != nil {
		t.Fatal(err)
	}
	breakdown, _ := raw["cost_details"].(map[string]any)
	if raw["total_tokens"] != float64(13) || raw["is_byok"] != false || breakdown["upstream_inference_prompt_cost"] != 0.00006 {
		t.Fatalf("raw usage = %s; the provider usage object must be kept verbatim", u.Raw)
	}
}

func TestChatStreamParsesEvents(t *testing.T) {
	var got capture
	sse := strings.Join([]string{
		`: OPENROUTER PROCESSING`,
		`data: {"id":"gen-2","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"Hel"},"finish_reason":null}]}`,
		`data: {"id":"gen-2","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":"stop"}]}`,
		`data: {"id":"gen-2","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}`,
		`data: [DONE]`, ``,
	}, "\n\n")
	server := fakeOpenRouter(t, &got, "text/event-stream", sse)
	defer server.Close()

	stream, err := testClient(t, server, noRetry).ChatStream(context.Background(), inference.ChatRequest{
		Model: "m", Messages: []inference.Message{{Role: inference.RoleUser, Content: "hi"}}})
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if got.accept != "text/event-stream" || got.body["stream"] != true {
		t.Fatalf("stream request accept=%q stream=%v", got.accept, got.body["stream"])
	}
	var text string
	var usage *inference.Usage
	for {
		chunk, err := stream.Recv()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		text += chunk.Delta
		if chunk.Usage != nil {
			usage = chunk.Usage
		}
	}
	if text != "Hello" || usage == nil || usage.Quantity(inference.MeterOutputTokens) != 2 {
		t.Fatalf("text=%q usage=%+v", text, usage)
	}
}

func TestChatStreamMidStreamError(t *testing.T) {
	var got capture
	sse := `data: {"id":"g","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"a"},"finish_reason":null}]}` +
		"\n\n" + `data: {"id":"g","object":"chat.completion.chunk","created":1,"model":"m","choices":[],"error":{"code":502,"message":"` + upstreamSecret + `"}}` + "\n\n"
	server := fakeOpenRouter(t, &got, "text/event-stream", sse)
	defer server.Close()
	stream, err := testClient(t, server, noRetry).ChatStream(context.Background(), inference.ChatRequest{
		Model: "m", Messages: []inference.Message{{Role: inference.RoleUser, Content: "hi"}}})
	if err != nil {
		t.Fatal(err)
	}
	defer stream.Close()
	if _, err := stream.Recv(); err != nil {
		t.Fatal(err)
	}
	_, err = stream.Recv()
	typed := inference.AsError(err)
	if typed.Kind != inference.KindUpstreamFailure || typed.Status != 502 || strings.Contains(typed.Error(), upstreamSecret) {
		t.Fatalf("mid-stream error = %+v (%s)", typed, typed.Error())
	}
}

// Numbers in decision state are data (IDs, amounts) and must reach the
// provider digit for digit, not through float64.
func TestDecisionStateNumbersAreExact(t *testing.T) {
	var got capture
	server := fakeOpenRouter(t, &got, "application/json", `{"id":"gen-dec-2","model":"m","answers":{},"usage":{}}`)
	defer server.Close()
	var request inference.DecisionRequest
	if err := json.Unmarshal([]byte(`{"model":"typesafe/jev-1.13",
		"state":{"order_id":12345678901234567891,"amount":0.1,"items":[9007199254740993]},
		"questions":{"a":{"type":"noul","instructions":"Refund?"}}}`), &request); err != nil {
		t.Fatal(err)
	}
	if _, err := testClient(t, server, noRetry).Decide(context.Background(), request); err != nil {
		t.Fatal(err)
	}
	for _, literal := range []string{"12345678901234567891", "0.1", "9007199254740993"} {
		if !strings.Contains(got.raw, literal) {
			t.Errorf("request body lost %s: %s", literal, got.raw)
		}
	}
}
