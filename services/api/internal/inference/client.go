package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

const (
	maxUpstreamErrorBytes = 8 << 10
	upstreamIdleTimeout   = 30 * time.Second
)

type readResult struct {
	n   int
	err error
}

type idleReadCloser struct {
	io.ReadCloser
	timeout time.Duration
	once    sync.Once
}

func (r *idleReadCloser) Read(p []byte) (int, error) {
	result := make(chan readResult, 1)
	go func() {
		n, err := r.ReadCloser.Read(p)
		result <- readResult{n: n, err: err}
	}()
	timer := time.NewTimer(r.timeout)
	defer timer.Stop()
	select {
	case value := <-result:
		return value.n, value.err
	case <-timer.C:
		r.once.Do(func() { _ = r.ReadCloser.Close() })
		return 0, context.DeadlineExceeded
	}
}

func withIdleDeadline(resp *http.Response) *http.Response {
	resp.Body = &idleReadCloser{ReadCloser: resp.Body, timeout: upstreamIdleTimeout}
	return resp
}

type Client struct {
	baseURL *url.URL
	http    *http.Client
}

func NewClient(rawURL string, client *http.Client) (*Client, error) {
	u, err := url.Parse(rawURL)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, fmt.Errorf("invalid Bifrost URL")
	}
	if client == nil {
		client = http.DefaultClient
	}
	return &Client{baseURL: u, http: client}, nil
}

func (c *Client) StreamCompletion(ctx context.Context, userID, requestID string, in CompletionRequest) (*http.Response, error) {
	body, err := completionBody(in)
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, err
	}
	u := c.baseURL.ResolveReference(&url.URL{Path: "/v1/chat/completions"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-Exec-User", userID)
	req.Header.Set("X-Request-ID", requestID)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer resp.Body.Close()
		b, _ := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamErrorBytes))
		return nil, &UpstreamError{Status: resp.StatusCode, Message: publicUpstreamMessage(b)}
	}
	return withIdleDeadline(resp), nil
}

func (c *Client) OpenSpeech(ctx context.Context, userID, requestID string, in TTSRequest) (*http.Response, error) {
	if strings.TrimSpace(in.Provider) == "" || strings.TrimSpace(in.Model) == "" || strings.TrimSpace(in.Text) == "" {
		return nil, errors.New("provider, model, and text are required")
	}
	model := in.Model
	if !strings.Contains(model, "/") {
		model = in.Provider + "/" + model
	}
	format := in.Format
	if format == "" {
		format = "mp3"
	}
	body := map[string]any{"model": model, "input": in.Text, "voice": in.Voice, "response_format": format}
	payload, _ := json.Marshal(body)
	u := c.baseURL.ResolveReference(&url.URL{Path: "/v1/audio/speech"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Exec-User", userID)
	req.Header.Set("X-Request-ID", requestID)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer resp.Body.Close()
		io.Copy(io.Discard, io.LimitReader(resp.Body, maxUpstreamErrorBytes))
		return nil, &UpstreamError{Status: resp.StatusCode, Message: "speech provider unavailable"}
	}
	return withIdleDeadline(resp), nil
}

func (c *Client) TranscribePCM(ctx context.Context, userID, requestID, provider, model, language string, pcm []byte) (string, error) {
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", "audio.wav")
	if err != nil {
		return "", err
	}
	if _, err = part.Write(wavPCM16(pcm, 16000, 1)); err != nil {
		return "", err
	}
	if !strings.Contains(model, "/") {
		model = provider + "/" + model
	}
	_ = mw.WriteField("model", model)
	if language != "" {
		_ = mw.WriteField("language", language)
	}
	if err = mw.Close(); err != nil {
		return "", err
	}
	u := c.baseURL.ResolveReference(&url.URL{Path: "/v1/audio/transcriptions"})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, u.String(), &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req.Header.Set("X-Exec-User", userID)
	req.Header.Set("X-Request-ID", requestID)
	resp, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	resp = withIdleDeadline(resp)
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		io.Copy(io.Discard, io.LimitReader(resp.Body, maxUpstreamErrorBytes))
		return "", &UpstreamError{Status: resp.StatusCode, Message: "transcription provider unavailable"}
	}
	var out struct {
		Text string `json:"text"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&out) != nil || out.Text == "" {
		return "", errors.New("invalid transcription response")
	}
	return out.Text, nil
}

func wavPCM16(pcm []byte, sampleRate, channels int) []byte {
	out := make([]byte, 44+len(pcm))
	copy(out[:4], "RIFF")
	putLE32(out[4:8], uint32(36+len(pcm)))
	copy(out[8:12], "WAVE")
	copy(out[12:16], "fmt ")
	putLE32(out[16:20], 16)
	out[20] = 1
	out[22] = byte(channels)
	putLE32(out[24:28], uint32(sampleRate))
	putLE32(out[28:32], uint32(sampleRate*channels*2))
	out[32] = byte(channels * 2)
	out[34] = 16
	copy(out[36:40], "data")
	putLE32(out[40:44], uint32(len(pcm)))
	copy(out[44:], pcm)
	return out
}
func putLE32(dst []byte, v uint32) {
	dst[0] = byte(v)
	dst[1] = byte(v >> 8)
	dst[2] = byte(v >> 16)
	dst[3] = byte(v >> 24)
}

var ErrCostLogNotReady = errors.New("Bifrost cost log not ready")

type CostLog struct {
	InputCostUSD, OutputCostUSD, ReasoningCostUSD, TotalCostUSD               string
	InputTokens, OutputTokens, TotalTokens, CachedReadTokens, ReasoningTokens int64
	Provider, Model                                                           string
	ProviderMS                                                                int64
}

func (c *Client) GetCostLog(ctx context.Context, requestID string) (CostLog, error) {
	u := c.baseURL.ResolveReference(&url.URL{Path: "/api/logs/" + url.PathEscape(requestID)})
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return CostLog{}, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return CostLog{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return CostLog{}, ErrCostLogNotReady
	}
	if resp.StatusCode != http.StatusOK {
		return CostLog{}, fmt.Errorf("Bifrost log status %d", resp.StatusCode)
	}
	dec := json.NewDecoder(io.LimitReader(resp.Body, 1<<20))
	dec.UseNumber()
	var v struct {
		Cost            json.RawMessage `json:"cost"`
		Provider, Model string
		Latency         int64
		TokenUsage      struct {
			PromptTokens     int64 `json:"prompt_tokens"`
			CompletionTokens int64 `json:"completion_tokens"`
			TotalTokens      int64 `json:"total_tokens"`
			PromptDetails    struct {
				CachedTokens     int64 `json:"cached_tokens"`
				CachedReadTokens int64 `json:"cached_read_tokens"`
			} `json:"prompt_tokens_details"`
			CompletionDetails struct {
				ReasoningTokens int64 `json:"reasoning_tokens"`
			} `json:"completion_tokens_details"`
		} `json:"token_usage"`
	}
	if err = dec.Decode(&v); err != nil {
		return CostLog{}, err
	}
	if len(v.Cost) == 0 || string(v.Cost) == "null" {
		return CostLog{}, ErrCostLogNotReady
	}
	cost, err := parseBifrostCost(v.Cost)
	if err != nil {
		return CostLog{}, err
	}
	cached := v.TokenUsage.PromptDetails.CachedReadTokens
	if cached == 0 {
		cached = v.TokenUsage.PromptDetails.CachedTokens
	}
	return CostLog{InputCostUSD: cost.Input, OutputCostUSD: cost.Output, ReasoningCostUSD: cost.Reasoning, TotalCostUSD: cost.Total, InputTokens: v.TokenUsage.PromptTokens, OutputTokens: v.TokenUsage.CompletionTokens, TotalTokens: v.TokenUsage.TotalTokens, CachedReadTokens: cached, ReasoningTokens: v.TokenUsage.CompletionDetails.ReasoningTokens, Provider: v.Provider, Model: v.Model, ProviderMS: v.Latency}, nil
}

type UpstreamError struct {
	Status  int
	Message string
}

func (e *UpstreamError) Error() string {
	return fmt.Sprintf("Bifrost status %d: %s", e.Status, e.Message)
}

func publicUpstreamMessage(body []byte) string {
	var v struct {
		Error any `json:"error"`
	}
	if json.Unmarshal(body, &v) == nil && v.Error != nil {
		return "inference provider rejected the request"
	}
	return "inference provider unavailable"
}

func completionBody(in CompletionRequest) (map[string]any, error) {
	if strings.TrimSpace(in.Provider) == "" || strings.TrimSpace(in.Model) == "" {
		return nil, errors.New("provider and model are required")
	}
	if in.MaxTokens <= 0 {
		in.MaxTokens = 4096
	}
	if in.MaxTokens > 65536 {
		return nil, errors.New("max_tokens exceeds limit")
	}
	messages, err := toBifrostMessages(in)
	if err != nil {
		return nil, err
	}
	model := in.Model
	if !strings.Contains(model, "/") {
		model = in.Provider + "/" + model
	}
	out := map[string]any{
		"model":                 model,
		"messages":              messages,
		"max_completion_tokens": in.MaxTokens,
		"stream":                true,
		"stream_options":        map[string]bool{"include_usage": true},
		"store":                 false,
	}
	if len(in.Tools) > 0 {
		tools := make([]any, 0, len(in.Tools))
		for _, tool := range in.Tools {
			if strings.TrimSpace(tool.Name) == "" {
				return nil, errors.New("tool name is required")
			}
			tools = append(tools, map[string]any{"type": "function", "function": map[string]any{
				"name": tool.Name, "description": tool.Description, "parameters": tool.InputSchema,
			}})
		}
		out["tools"] = tools
	}
	if in.Thinking {
		budget := in.ThinkingBudget
		if budget <= 0 {
			budget = 2048
		}
		out["reasoning"] = map[string]any{"enabled": true, "max_tokens": budget}
	}
	return out, nil
}

func toBifrostMessages(in CompletionRequest) ([]any, error) {
	out := make([]any, 0, len(in.Messages)+1)
	if in.System != "" {
		out = append(out, map[string]any{"role": "system", "content": in.System})
	}
	for _, msg := range in.Messages {
		if msg.Role != "user" && msg.Role != "assistant" {
			return nil, errors.New("message role must be user or assistant")
		}
		var content any
		if err := json.Unmarshal(msg.Content, &content); err != nil {
			return nil, errors.New("invalid message content")
		}
		if text, ok := content.(string); ok {
			out = append(out, map[string]any{"role": msg.Role, "content": text})
			continue
		}
		blocks, ok := content.([]any)
		if !ok {
			return nil, errors.New("message content must be text or blocks")
		}
		var text strings.Builder
		var calls []any
		var results []any
		for _, raw := range blocks {
			b, ok := raw.(map[string]any)
			if !ok {
				return nil, errors.New("invalid content block")
			}
			switch b["type"] {
			case "text":
				text.WriteString(stringValue(b["text"]))
			case "tool_use":
				args, _ := json.Marshal(b["input"])
				calls = append(calls, map[string]any{"id": stringValue(b["id"]), "type": "function", "function": map[string]any{"name": stringValue(b["name"]), "arguments": string(args)}})
			case "tool_result":
				results = append(results, map[string]any{"role": "tool", "tool_call_id": stringValue(b["tool_use_id"]), "content": stringValue(b["content"])})
			default:
				return nil, errors.New("unsupported content block")
			}
		}
		if msg.Role == "assistant" {
			m := map[string]any{"role": "assistant", "content": text.String()}
			if len(calls) > 0 {
				m["tool_calls"] = calls
			}
			out = append(out, m)
		} else {
			if text.Len() > 0 {
				out = append(out, map[string]any{"role": "user", "content": text.String()})
			}
			out = append(out, results...)
		}
	}
	return out, nil
}

func stringValue(v any) string { s, _ := v.(string); return s }
