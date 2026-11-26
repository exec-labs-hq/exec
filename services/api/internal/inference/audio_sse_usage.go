package inference

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"strconv"
	"strings"
)

func (r *LyriaSSEReader) parseSSEError(raw []byte) error {
	var payload struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(raw, &payload)
	kind := KindUpstreamFailure
	if payload.Code >= 400 {
		kind = KindForStatus(payload.Code)
	}
	msg := payload.Message
	if len(msg) > 256 {
		msg = strings.ToValidUTF8(msg[:256], "")
	}
	return &Error{Kind: kind, Provider: r.provider, Status: payload.Code, Upstream: msg}
}

func (r *LyriaSSEReader) parseSSEUsage(raw []byte) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return
	}
	var payload struct {
		Cost             json.RawMessage `json:"cost"`
		PromptTokens     int64           `json:"prompt_tokens"`
		CompletionTokens int64           `json:"completion_tokens"`
	}
	if err := json.Unmarshal(trimmed, &payload); err != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if cost, ok := parseSSECostField(payload.Cost); ok {
		r.usage.Cost = cost
	}
	setTokenMeter(&r.usage, MeterInputTokens, payload.PromptTokens)
	setTokenMeter(&r.usage, MeterOutputTokens, payload.CompletionTokens)
	r.usage.Raw = append(json.RawMessage(nil), trimmed...)
}

func parseSSECostField(raw json.RawMessage) (string, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return "", false
	}
	var num float64
	if err := json.Unmarshal(trimmed, &num); err == nil {
		if num < 0 || math.IsNaN(num) || math.IsInf(num, 0) {
			return "", false
		}
		text := strconv.FormatFloat(num, 'f', 12, 64)
		return strings.TrimSuffix(strings.TrimRight(text, "0"), "."), true
	}
	var str string
	if err := json.Unmarshal(trimmed, &str); err == nil {
		str = strings.TrimSpace(str)
		if imageUSD.MatchString(str) {
			return str, true
		}
	}
	return "", false
}

func setTokenMeter(u *Usage, name string, quantity int64) {
	if quantity <= 0 {
		return
	}
	for i := range u.Meters {
		if u.Meters[i].Name == name {
			u.Meters[i].Quantity = quantity
			return
		}
	}
	u.Meters = append(u.Meters, Meter{Name: name, Unit: UnitToken, Quantity: quantity})
}

func (r *LyriaSSEReader) enterDeltaAudio(line *sseLineReader) (bool, error) {
	return r.enterObjectKey(line, 4, "audio", func() (bool, error) {
		return r.enterObjectKey(line, 5, "data", func() (bool, error) {
			open, err := line.skipWS()
			if err != nil {
				return false, r.truncatedLineErr(err)
			}
			if open == '"' {
				return true, nil
			}
			_ = line.unreadByte()
			if err := line.skipValue(5); err != nil {
				return false, r.truncatedLineErr(err)
			}
			return false, nil
		})
	})
}

func (r *LyriaSSEReader) enterObjectKey(line *sseLineReader, depth int, want string, onMatch func() (bool, error)) (bool, error) {
	b, err := line.skipWS()
	if err != nil {
		return false, r.truncatedLineErr(err)
	}
	if b != '{' {
		_ = line.unreadByte()
		if err := line.skipValue(depth); err != nil {
			return false, r.truncatedLineErr(err)
		}
		return false, nil
	}
	next, err := line.skipWS()
	if err != nil {
		return false, r.truncatedLineErr(err)
	}
	if next == '}' {
		return false, nil
	}
	_ = line.unreadByte()
	for {
		key, err := line.readShortString(64)
		if err != nil || line.expectByte(':') != nil {
			return false, r.truncatedLineErr(err)
		}
		if key == want {
			if entered, err := onMatch(); err != nil || entered {
				return entered, err
			}
		} else if err := line.skipValue(depth); err != nil {
			return false, r.truncatedLineErr(err)
		}
		sep, err := line.skipWS()
		if err != nil {
			return false, r.truncatedLineErr(err)
		}
		if sep == '}' {
			return false, nil
		}
		if sep != ',' {
			return false, &Error{Kind: KindBadResponse, Provider: r.provider}
		}
	}
}

func (r *LyriaSSEReader) readFinishReason(line *sseLineReader) error {
	reason, ok, err := readOptionalShortString(line, 64)
	if err != nil {
		return r.truncatedLineErr(err)
	}
	if !ok || reason == "" {
		return nil
	}
	if reason == "error" || reason == "network_error" {
		r.finishErr = &Error{Kind: KindUpstreamFailure, Provider: r.provider}
		return nil
	}
	r.sawFinish = true
	return nil
}

func readOptionalShortString(line *sseLineReader, limit int) (string, bool, error) {
	b, err := line.skipWS()
	if err != nil {
		return "", false, err
	}
	_ = line.unreadByte()
	if b == '"' {
		val, err := line.readShortString(limit)
		return val, err == nil, err
	}
	return "", false, line.skipValue(1)
}

func (r *LyriaSSEReader) truncatedLineErr(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return r.classifyReadErr(err)
	}
	return &Error{Kind: KindNetwork, Provider: r.provider, Err: io.ErrUnexpectedEOF}
}
