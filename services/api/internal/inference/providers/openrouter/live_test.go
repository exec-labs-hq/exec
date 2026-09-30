package openrouter

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/exec/api/internal/inference"
)

// TestLive exercises the real OpenRouter API. It spends a few cents, so it runs
// only when OPENROUTER_LIVE=1 and OPENROUTER_API_KEY are both set.
func TestLive(t *testing.T) {
	key := os.Getenv("OPENROUTER_API_KEY")
	if os.Getenv("OPENROUTER_LIVE") != "1" || key == "" {
		t.Skip("set OPENROUTER_LIVE=1 and OPENROUTER_API_KEY to run")
	}
	client, err := New(Config{APIKey: key, AppTitle: "Exec (live test)"})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	t.Run("decide with jev", func(t *testing.T) {
		response, err := client.Decide(ctx, inference.DecisionRequest{
			Model: "typesafe/jev-1.13",
			State: inference.Object(map[string]any{"request": "fix the build", "command": "rm -rf dist && npm run build"}),
			Questions: map[string]inference.Question{
				"reversible": {Type: inference.QuestionNoul, Instructions: inference.Text("Is this command safe to undo?")},
				"action": {Type: inference.QuestionChoice, Instructions: inference.Text("What should happen?"),
					Criteria: inference.Criteria{Labels: map[string]inference.Content{
						"run": inference.Text("Safe"), "ask": inference.Text("Unclear"), "deny": inference.Text("Dangerous")}}},
				"risk": {Type: inference.QuestionScore, Instructions: inference.Text("How risky is it?"),
					Criteria: inference.Criteria{Levels: []inference.Content{inference.Text("none"), inference.Text("low"), inference.Text("high")}}},
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		if response.ID == "" || response.Usage.Quantity(inference.MeterInputTokens) == 0 || response.Usage.Cost == "" {
			t.Fatalf("missing id or usage: %+v", response)
		}
		if response.Answers["reversible"].Noul == nil || response.Answers["action"].Choice == "" || response.Answers["risk"].Score == nil {
			t.Fatalf("incomplete answers: %+v", response.Answers)
		}
	})

	t.Run("chat", func(t *testing.T) {
		response, err := client.Chat(ctx, inference.ChatRequest{
			Model:     "~anthropic/claude-haiku-latest",
			Messages:  []inference.Message{{Role: inference.RoleUser, Content: "Reply with the single word: pong"}},
			MaxTokens: ptr(int64(16)),
		})
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(strings.ToLower(response.Message.Content), "pong") || response.Usage.Quantity(inference.MeterOutputTokens) == 0 {
			t.Fatalf("unexpected chat response: %+v", response)
		}
	})

	t.Run("chat stream", func(t *testing.T) {
		stream, err := client.ChatStream(ctx, inference.ChatRequest{
			Model:     "~anthropic/claude-haiku-latest",
			Messages:  []inference.Message{{Role: inference.RoleUser, Content: "Count from 1 to 5, digits only."}},
			MaxTokens: ptr(int64(32)),
		})
		if err != nil {
			t.Fatal(err)
		}
		defer stream.Close()
		var text strings.Builder
		var usage *inference.Usage
		for {
			chunk, err := stream.Recv()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				t.Fatal(err)
			}
			text.WriteString(chunk.Delta)
			if chunk.Usage != nil {
				usage = chunk.Usage
			}
		}
		if !strings.Contains(text.String(), "5") || usage == nil || usage.Quantity(inference.MeterOutputTokens) == 0 {
			t.Fatalf("stream text=%q usage=%+v", text.String(), usage)
		}
	})

	t.Run("models", func(t *testing.T) {
		models, err := client.Models(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if len(models) < 50 {
			t.Fatalf("catalog has only %d models", len(models))
		}
	})

	t.Run("unknown model is typed", func(t *testing.T) {
		_, err := client.Chat(ctx, inference.ChatRequest{
			Model:    "exec-test/does-not-exist",
			Messages: []inference.Message{{Role: inference.RoleUser, Content: "hi"}},
		})
		typed := inference.AsError(err)
		if typed == nil || typed.Status < 400 || typed.Kind == inference.KindInternal {
			t.Fatalf("unknown model error = %#v", typed)
		}
		t.Logf("unknown model -> kind=%s status=%d", typed.Kind, typed.Status)
	})

	t.Run("bad key is provider_credentials", func(t *testing.T) {
		bad, _ := New(Config{APIKey: "sk-or-v1-invalid"})
		_, err := bad.Decide(ctx, inference.DecisionRequest{
			Model: "typesafe/jev-1.13", State: inference.Text("x"),
			Questions: map[string]inference.Question{"a": {Type: inference.QuestionNoul, Instructions: inference.Text("Is x a letter?")}},
		})
		if kind := inference.AsError(err).Kind; kind != inference.KindProviderCredentials {
			t.Fatalf("bad key kind = %s (%v)", kind, err)
		}
	})
}

func ptr[T any](value T) *T { return &value }
