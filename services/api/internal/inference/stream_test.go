package inference

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestCompletionBodyMapsNeutralContract(t *testing.T) {
	body, err := completionBody(CompletionRequest{
		Provider: "anthropic", Model: "claude-sonnet-4-6", System: "system",
		Messages: []Message{{Role: "user", Content: json.RawMessage(`"hello"`)}},
		Tools:    []Tool{{Name: "bash", Description: "run", InputSchema: map[string]any{"type": "object"}}},
		Thinking: true, ThinkingBudget: 3000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if body["model"] != "anthropic/claude-sonnet-4-6" || body["store"] != false || body["stream"] != true {
		t.Fatalf("unexpected body: %#v", body)
	}
	if body["reasoning"].(map[string]any)["max_tokens"] != 3000 {
		t.Fatalf("reasoning = %#v", body["reasoning"])
	}
	messages := body["messages"].([]any)
	if len(messages) != 2 || messages[0].(map[string]any)["role"] != "system" {
		t.Fatalf("messages = %#v", messages)
	}
}

func TestParseCompletionStreamWithoutCostRemainsPendingForLogReconciliation(t *testing.T) {
	stream := "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":2,\"completion_tokens\":1,\"total_tokens\":3}}\n\ndata: [DONE]\n\n"
	summary, err := ParseCompletionStream(strings.NewReader(stream), func(CompletionEvent) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if summary.HasCost || summary.TotalTokens != 3 {
		t.Fatalf("summary=%#v", summary)
	}
}

func TestParseCompletionStream(t *testing.T) {
	stream := strings.Join([]string{
		`data: {"id":"req_bf","choices":[{"delta":{"content":"hel","tool_calls":[{"index":0,"id":"call_1","function":{"name":"bash","arguments":"{\"cmd\":"}}]}}],"extra_fields":{"provider":"anthropic","resolved_model_used":"claude","latency":12}}`,
		``,
		`data: {"choices":[{"delta":{"content":"lo","reasoning":"why","tool_calls":[{"index":0,"function":{"arguments":"\"pwd\"}"}}]}}]}`,
		``,
		`data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14,"prompt_tokens_details":{"cached_read_tokens":3,"cached_write_tokens":2},"completion_tokens_details":{"reasoning_tokens":1},"cost":{"input_tokens_cost":0.00003,"output_tokens_cost":0.00006,"reasoning_tokens_cost":0.00001,"total_cost":0.00010}}}`,
		``, `data: [DONE]`, ``,
	}, "\n")
	var events []CompletionEvent
	summary, err := ParseCompletionStream(bytes.NewBufferString(stream), func(ev CompletionEvent) error { events = append(events, ev); return nil })
	if err != nil {
		t.Fatal(err)
	}
	if summary.InputTokens != 10 || summary.OutputTokens != 4 || summary.TotalTokens != 14 || summary.CacheReadTokens != 3 || summary.ReasoningTokens != 1 || !summary.HasCost || summary.InputCostUSD != "0.00003" || summary.OutputCostUSD != "0.00006" || summary.ReasoningCostUSD != "0.00001" || summary.TotalCostUSD != "0.00010" {
		t.Fatalf("summary = %#v", summary)
	}
	if len(events) != 5 {
		t.Fatalf("events = %#v", events)
	}
	if events[2].Kind != "reasoning" || events[3].Kind != "tool_call" || events[3].Args["cmd"] != "pwd" {
		t.Fatalf("events = %#v", events)
	}
	if events[4].Kind != "usage" {
		t.Fatalf("last event = %#v", events[4])
	}
}
