package inference

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
)

const maxSSELineBytes = 1 << 20

type StreamSummary struct {
	InputTokens, OutputTokens, ReasoningTokens int64
	CacheReadTokens, CacheWriteTokens          int64
	TotalTokens                                int64
	InputCostUSD, OutputCostUSD                string
	ReasoningCostUSD, TotalCostUSD             string
	HasCost                                    bool
	Provider, Model                            string
	ProviderMS, EventCount, BytesOut           int64
}

type toolDelta struct{ id, name, args string }

// ParseCompletionStream consumes Bifrost's OpenAI-compatible SSE stream and
// emits Exec events. It tolerates arbitrary transport chunk boundaries because
// framing is line based and bounded.
func ParseCompletionStream(r io.Reader, emit func(CompletionEvent) error) (StreamSummary, error) {
	s := bufio.NewScanner(r)
	s.Buffer(make([]byte, 16<<10), maxSSELineBytes)
	tools := map[int]*toolDelta{}
	var summary StreamSummary
	for s.Scan() {
		line := strings.TrimSuffix(s.Text(), "\r")
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk bifrostChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			return summary, fmt.Errorf("decode Bifrost stream: %w", err)
		}
		if chunk.Error != nil {
			return summary, errors.New("Bifrost stream error")
		}
		if chunk.Extra.Provider != "" {
			summary.Provider = chunk.Extra.Provider
		}
		if chunk.Extra.ResolvedModel != "" {
			summary.Model = chunk.Extra.ResolvedModel
		}
		if chunk.Extra.Latency > 0 {
			summary.ProviderMS = chunk.Extra.Latency
		}
		for _, choice := range chunk.Choices {
			if choice.Delta.Content != "" {
				ev := CompletionEvent{Kind: "text", Text: choice.Delta.Content}
				if err := emit(ev); err != nil {
					return summary, err
				}
				summary.EventCount++
				summary.BytesOut += int64(len(choice.Delta.Content))
			}
			reasoning := choice.Delta.Reasoning
			if reasoning == "" {
				reasoning = choice.Delta.ReasoningContent
			}
			if reasoning != "" {
				if err := emit(CompletionEvent{Kind: "reasoning", Text: reasoning}); err != nil {
					return summary, err
				}
				summary.EventCount++
				summary.BytesOut += int64(len(reasoning))
			}
			for _, td := range choice.Delta.ToolCalls {
				cur := tools[td.Index]
				if cur == nil {
					cur = &toolDelta{}
					tools[td.Index] = cur
				}
				if td.ID != "" {
					cur.id = td.ID
				}
				if td.Function.Name != "" {
					cur.name = td.Function.Name
				}
				cur.args += td.Function.Arguments
			}
		}
		if chunk.Usage != nil {
			summary.InputTokens = chunk.Usage.PromptTokens
			summary.OutputTokens = chunk.Usage.CompletionTokens
			summary.TotalTokens = chunk.Usage.TotalTokens
			if summary.TotalTokens == 0 {
				summary.TotalTokens = summary.InputTokens + summary.OutputTokens
			}
			summary.ReasoningTokens = chunk.Usage.CompletionDetails.ReasoningTokens
			summary.CacheReadTokens = chunk.Usage.PromptDetails.CachedReadTokens
			if summary.CacheReadTokens == 0 {
				summary.CacheReadTokens = chunk.Usage.PromptDetails.CachedTokens
			}
			summary.CacheWriteTokens = chunk.Usage.PromptDetails.CachedWriteTokens
			if len(chunk.Usage.Cost) > 0 && string(chunk.Usage.Cost) != "null" {
				cost, err := parseBifrostCost(chunk.Usage.Cost)
				if err != nil {
					return summary, err
				}
				summary.InputCostUSD = cost.Input
				summary.OutputCostUSD = cost.Output
				summary.ReasoningCostUSD = cost.Reasoning
				summary.TotalCostUSD = cost.Total
				summary.HasCost = true
			}
		}
	}
	if err := s.Err(); err != nil {
		return summary, err
	}
	for i := 0; i < len(tools); i++ {
		cur := tools[i]
		if cur == nil {
			continue
		}
		args := map[string]any{}
		if cur.args != "" && json.Unmarshal([]byte(cur.args), &args) != nil {
			return summary, errors.New("invalid streamed tool arguments")
		}
		if err := emit(CompletionEvent{Kind: "tool_call", ID: cur.id, Name: cur.name, Args: args}); err != nil {
			return summary, err
		}
		summary.EventCount++
	}
	if summary.InputTokens > 0 || summary.OutputTokens > 0 {
		if err := emit(CompletionEvent{Kind: "usage", InputTokens: summary.InputTokens, OutputTokens: summary.OutputTokens, ReasoningTokens: summary.ReasoningTokens, CacheReadTokens: summary.CacheReadTokens, CacheWriteTokens: summary.CacheWriteTokens}); err != nil {
			return summary, err
		}
		summary.EventCount++
	}
	return summary, nil
}

type bifrostChunk struct {
	ID      string `json:"id"`
	Choices []struct {
		Delta struct {
			Content          string `json:"content"`
			Reasoning        string `json:"reasoning"`
			ReasoningContent string `json:"reasoning_content"`
			ToolCalls        []struct {
				Index    int    `json:"index"`
				ID       string `json:"id"`
				Function struct {
					Name      string `json:"name"`
					Arguments string `json:"arguments"`
				} `json:"function"`
			} `json:"tool_calls"`
		} `json:"delta"`
	} `json:"choices"`
	Usage *struct {
		PromptTokens     int64           `json:"prompt_tokens"`
		CompletionTokens int64           `json:"completion_tokens"`
		TotalTokens      int64           `json:"total_tokens"`
		Cost             json.RawMessage `json:"cost"`
		PromptDetails    struct {
			CachedTokens      int64 `json:"cached_tokens"`
			CachedReadTokens  int64 `json:"cached_read_tokens"`
			CachedWriteTokens int64 `json:"cached_write_tokens"`
		} `json:"prompt_tokens_details"`
		CompletionDetails struct {
			ReasoningTokens int64 `json:"reasoning_tokens"`
		} `json:"completion_tokens_details"`
	} `json:"usage"`
	Extra struct {
		Provider      string `json:"provider"`
		ResolvedModel string `json:"resolved_model_used"`
		Latency       int64  `json:"latency"`
	} `json:"extra_fields"`
	Error any `json:"error"`
}

type parsedCost struct{ Input, Output, Reasoning, Total string }

func parseBifrostCost(raw json.RawMessage) (parsedCost, error) {
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	var value any
	if err := dec.Decode(&value); err != nil {
		return parsedCost{}, errors.New("invalid Bifrost cost")
	}
	if number, ok := value.(json.Number); ok {
		total, err := nonNegativeNumber(number)
		return parsedCost{Total: total}, err
	}
	object, ok := value.(map[string]any)
	if !ok {
		return parsedCost{}, errors.New("invalid Bifrost cost")
	}
	read := func(key string) (string, error) {
		value, exists := object[key]
		if !exists {
			return "0", nil
		}
		number, ok := value.(json.Number)
		if !ok {
			return "", errors.New("invalid Bifrost cost")
		}
		return nonNegativeNumber(number)
	}
	input, err := read("input_tokens_cost")
	if err != nil {
		return parsedCost{}, err
	}
	output, err := read("output_tokens_cost")
	if err != nil {
		return parsedCost{}, err
	}
	reasoning, err := read("reasoning_tokens_cost")
	if err != nil {
		return parsedCost{}, err
	}
	total, err := read("total_cost")
	if err != nil {
		return parsedCost{}, err
	}
	return parsedCost{Input: input, Output: output, Reasoning: reasoning, Total: total}, nil
}

func nonNegativeNumber(number json.Number) (string, error) {
	raw := number.String()
	if strings.HasPrefix(raw, "-") {
		return "", errors.New("negative Bifrost cost")
	}
	return raw, nil
}
