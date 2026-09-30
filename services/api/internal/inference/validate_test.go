package inference

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

type nopDecider struct{}

func (nopDecider) Decide(context.Context, DecisionRequest) (DecisionResponse, error) {
	return DecisionResponse{}, nil
}

func noul(instructions string) Question {
	return Question{Type: QuestionNoul, Instructions: Text(instructions)}
}

func TestDecisionValidate(t *testing.T) {
	t.Parallel()
	labels := func(n int) map[string]Content {
		out := map[string]Content{}
		for i := 0; i < n; i++ {
			out[fmt.Sprintf("l%d", i)] = Text("option")
		}
		return out
	}
	levels := func(n int) []Content {
		out := make([]Content, n)
		for i := range out {
			out[i] = Text("level")
		}
		return out
	}
	many := map[string]Question{}
	for i := 0; i <= MaxQuestions; i++ {
		many[fmt.Sprintf("q%d", i)] = noul("?")
	}
	valid := DecisionRequest{State: Text("s"), Questions: map[string]Question{
		"a": noul("Is it?"),
		"b": {Type: QuestionChoice, Instructions: Text("Which?"), Criteria: Criteria{Labels: map[string]Content{"x": {}, "y": Text("why")}}},
		"c": {Type: QuestionScore, Instructions: Object(map[string]any{"ask": "How much?"}), Criteria: Criteria{Levels: levels(3)}},
		"d": {Type: QuestionNoul, Instructions: Text("?"), Criteria: Criteria{Labels: map[string]Content{"true": Text("t"), "false": Text("f")}}},
	}}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid request rejected: %v", err)
	}
	cases := map[string]DecisionRequest{
		"no state":         {Questions: map[string]Question{"a": noul("?")}},
		"blank state":      {State: Text("  "), Questions: map[string]Question{"a": noul("?")}},
		"no questions":     {State: Text("s")},
		"too many":         {State: Text("s"), Questions: many},
		"bad key":          {State: Text("s"), Questions: map[string]Question{"a b": noul("?")}},
		"no instructions":  {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionNoul}}},
		"unknown type":     {State: Text("s"), Questions: map[string]Question{"a": {Type: "vote", Instructions: Text("?")}}},
		"one choice":       {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionChoice, Instructions: Text("?"), Criteria: Criteria{Labels: labels(1)}}}},
		"too many choices": {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionChoice, Instructions: Text("?"), Criteria: Criteria{Labels: labels(33)}}}},
		"choice as array":  {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionChoice, Instructions: Text("?"), Criteria: Criteria{Levels: levels(3)}}}},
		"half noul":        {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionNoul, Instructions: Text("?"), Criteria: Criteria{Labels: map[string]Content{"true": Text("t")}}}}},
		"one level":        {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionScore, Instructions: Text("?"), Criteria: Criteria{Levels: levels(1)}}}},
		"blank level":      {State: Text("s"), Questions: map[string]Question{"a": {Type: QuestionScore, Instructions: Text("?"), Criteria: Criteria{Levels: []Content{Text("a"), Text(" ")}}}}},
	}
	for name, request := range cases {
		if err := request.Validate(); !isKind(err, KindInvalidRequest) {
			t.Errorf("%s: error = %v, want invalid_request", name, err)
		}
	}
}

func TestDecisionJSONShapes(t *testing.T) {
	t.Parallel()
	body := `{"model":"decide","state":{"ticket":"blank checkout"},"questions":{
		"team":{"type":"choice","instructions":"Which team?","criteria":{"payments":"Checkout","frontend":null}},
		"urgency":{"type":"score","instructions":"How urgent?","criteria":["later","now"]}}}`
	var request DecisionRequest
	if err := json.Unmarshal([]byte(body), &request); err != nil {
		t.Fatal(err)
	}
	if err := request.Validate(); err != nil {
		t.Fatalf("decoded request invalid: %v", err)
	}
	if len(request.Questions["team"].Criteria.Labels) != 2 || len(request.Questions["urgency"].Criteria.Levels) != 2 {
		t.Fatalf("criteria decoded wrong: %+v", request.Questions)
	}
	encoded, err := json.Marshal(request)
	if err != nil || !strings.Contains(string(encoded), `"criteria":["later","now"]`) {
		t.Fatalf("round trip = %s, %v", encoded, err)
	}
	for _, bad := range []string{`{"state":42}`, `{"state":true}`, `{"questions":{"a":{"criteria":"x"}}}`} {
		if err := json.Unmarshal([]byte(bad), &request); err == nil {
			t.Errorf("%s: expected a decode error", bad)
		}
	}
}

func TestChatValidate(t *testing.T) {
	t.Parallel()
	user := []Message{{Role: RoleUser, Content: "hi"}}
	f := func(v float64) *float64 { return &v }
	n := func(v int64) *int64 { return &v }
	valid := ChatRequest{Messages: user, MaxTokens: n(10), Temperature: f(0), TopP: f(1), Stop: []string{"x"},
		ResponseFormat: &ResponseFormat{Type: FormatJSONSchema, JSONSchema: &JSONSchema{Name: "s", Schema: map[string]any{"type": "object"}}}}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid chat rejected: %v", err)
	}
	cases := map[string]ChatRequest{
		"no messages":     {},
		"bad role":        {Messages: []Message{{Role: "tool", Content: "x"}}},
		"blank content":   {Messages: []Message{{Role: RoleUser, Content: " "}}},
		"too many falls":  {Messages: user, Fallbacks: []string{"a", "b", "c", "d"}},
		"zero max tokens": {Messages: user, MaxTokens: n(0)},
		"hot temperature": {Messages: user, Temperature: f(2.5)},
		"zero top_p":      {Messages: user, TopP: f(0)},
		"too many stops":  {Messages: user, Stop: []string{"a", "b", "c", "d", "e"}},
		"bad format":      {Messages: user, ResponseFormat: &ResponseFormat{Type: "xml"}},
		"schema no name":  {Messages: user, ResponseFormat: &ResponseFormat{Type: FormatJSONSchema, JSONSchema: &JSONSchema{Schema: map[string]any{"a": 1}}}},
		"text w/ schema":  {Messages: user, ResponseFormat: &ResponseFormat{Type: FormatText, JSONSchema: &JSONSchema{Name: "s"}}},
	}
	for name, request := range cases {
		if err := request.Validate(); !isKind(err, KindInvalidRequest) {
			t.Errorf("%s: error = %v, want invalid_request", name, err)
		}
	}
}
