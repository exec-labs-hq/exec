package openrouter

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/exec/api/internal/inference"
)

const maxUpstreamErrorBytes = 4096

func (c *Client) GenerateAudio(ctx context.Context, request inference.AudioRequest) (inference.AudioStream, error) {
	switch request.Kind {
	case inference.MediaKindMusic, inference.MediaKindSFX:
		return c.generateMusicStream(ctx, request)
	case inference.MediaKindVoice:
		return c.generateSpeechStream(ctx, request)
	default:
		return nil, &inference.Error{Kind: inference.KindInvalidRequest, Provider: Name, Detail: "unsupported audio kind"}
	}
}

func (c *Client) generateMusicStream(ctx context.Context, request inference.AudioRequest) (inference.AudioStream, error) {
	lengthS := 60
	if request.Params.LengthS != nil {
		lengthS = *request.Params.LengthS
	}
	instrumental := true
	if request.Params.Instrumental != nil {
		instrumental = *request.Params.Instrumental
	}
	prompt, err := inference.BuildAudioPrompt(request.Kind, request.Prompt, lengthS, instrumental)
	if err != nil {
		return nil, err
	}
	payload := map[string]any{
		"model":      request.Model,
		"stream":     true,
		"modalities": []string{"text", "audio"},
		"audio":      map[string]any{"format": "mp3"},
		"messages":   []map[string]string{{"role": "user", "content": prompt}},
	}
	resp, meta, err := c.postPaidJSON(ctx, "/api/v1/chat/completions", payload)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return nil, readHTTPError(resp, meta)
	}
	if strings.HasPrefix(strings.ToLower(resp.Header.Get("Content-Type")), "audio/") {
		var u inference.Usage
		u.Add(inference.MeterAudioSeconds, inference.UnitSeconds, int64(lengthS), "")
		return openRawAudioStream(resp, request.Model, u)
	}
	return inference.NewLyriaSSEReader(resp.Body, Name, request.Model)
}

func (c *Client) generateSpeechStream(ctx context.Context, request inference.AudioRequest) (inference.AudioStream, error) {
	body := map[string]any{
		"model": request.Model,
		"input": request.Text,
		// Gemini and HeyGen answer 400 to any other format; PCM is wrapped as WAV below.
		"response_format": "pcm",
	}
	if request.Params.Voice != "" {
		body["voice"] = request.Params.Voice
	}
	if request.Params.Speed != nil {
		body["speed"] = *request.Params.Speed
	}
	if request.Params.Instructions != "" {
		body["instructions"] = request.Params.Instructions
	}
	if len(request.InputReferences) > 0 {
		refs := make([]map[string]any, 0, len(request.InputReferences))
		for _, ref := range request.InputReferences {
			format, _ := inference.AudioFormatForMediaType(ref.MediaType)
			audio := map[string]any{"data": ref.B64}
			if format != "" {
				audio["format"] = format
			}
			refs = append(refs, map[string]any{"type": "input_audio", "input_audio": audio})
		}
		body["input_references"] = refs
	}
	resp, meta, err := c.postPaidJSON(ctx, "/api/v1/audio/speech", body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return nil, readHTTPError(resp, meta)
	}
	if strings.HasPrefix(strings.ToLower(resp.Header.Get("Content-Type")), "application/json") {
		_ = resp.Body.Close()
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	var u inference.Usage
	u.Add(inference.MeterInputCharacters, inference.UnitCharacters, int64(utf8.RuneCountInString(request.Text)), "")
	if rate, channels, ok := pcmFormat(resp.Header.Get("Content-Type")); ok {
		reqID := firstNonEmpty(resp.Header.Get("X-Generation-Id"), resp.Header.Get("Openrouter-Generation-Id"), resp.Header.Get("X-Request-Id"))
		return openPCMSpeechStream(resp.Body, request.Model, reqID, rate, channels, u)
	}
	return openRawAudioStream(resp, request.Model, u)
}

// postPaidJSON sends one paid POST without any retry.
func (c *Client) postPaidJSON(ctx context.Context, path string, body any) (*http.Response, *responseMeta, error) {
	encoded, err := json.Marshal(body)
	if err != nil {
		return nil, nil, &inference.Error{Kind: inference.KindInternal, Provider: Name, Err: err}
	}
	ctx, meta := withMeta(ctx)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(encoded))
	if err != nil {
		return nil, meta, &inference.Error{Kind: inference.KindInternal, Provider: Name, Err: err}
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.rawHTTP.Do(req)
	if err != nil {
		return nil, meta, toError(err, meta)
	}
	return resp, meta, nil
}

func readHTTPError(resp *http.Response, meta *responseMeta) error {
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, maxUpstreamErrorBytes))
	var envelope struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(raw, &envelope)
	err := &inference.Error{
		Kind:     inference.KindForStatus(resp.StatusCode),
		Provider: Name,
		Status:   resp.StatusCode,
		Upstream: truncate(envelope.Error.Message, maxUpstreamMessage),
	}
	if meta != nil {
		err.RetryAfter = meta.retryAfter
	}
	return err
}

type rawAudioStream struct {
	reader      io.Reader
	closer      io.Closer
	contentType string
	model       string
	requestID   string
	usage       inference.Usage
}

// openRawAudioStream peeks the first chunk (<= 4 KiB) so failures before the first
// audio byte return an error before HTTP 200 headers are committed.
func openRawAudioStream(resp *http.Response, model string, usage inference.Usage) (inference.AudioStream, error) {
	head := make([]byte, 4096)
	n, err := resp.Body.Read(head)
	if n == 0 {
		_ = resp.Body.Close()
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, toError(err, nil)
		}
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	ct, ok := inference.NormalizeOutputAudioContentType(resp.Header.Get("Content-Type"), head[:n])
	if !ok {
		_ = resp.Body.Close()
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	reqID := firstNonEmpty(resp.Header.Get("X-Generation-Id"), resp.Header.Get("Openrouter-Generation-Id"), resp.Header.Get("X-Request-Id"))
	var reader io.Reader = bytes.NewReader(head[:n])
	if !errors.Is(err, io.EOF) {
		reader = io.MultiReader(reader, resp.Body)
	}
	return &rawAudioStream{reader: reader, closer: resp.Body, contentType: ct, model: model, requestID: reqID, usage: usage}, nil
}

func (s *rawAudioStream) Read(p []byte) (int, error) { return s.reader.Read(p) }
func (s *rawAudioStream) Close() error               { return s.closer.Close() }
func (s *rawAudioStream) ContentType() string        { return s.contentType }
func (s *rawAudioStream) Model() string              { return s.model }
func (s *rawAudioStream) ProviderRequestID() string  { return s.requestID }
func (s *rawAudioStream) Usage() inference.Usage     { return s.usage }

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}
