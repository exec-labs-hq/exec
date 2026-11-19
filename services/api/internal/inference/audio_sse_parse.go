package inference

import (
	"encoding/json"
	"math"
	"slices"
	"strconv"
	"strings"
)

func (r *LyriaSSEReader) finishAudioLine() error {
	for range 3 {
		sep, err := r.line.skipWS()
		if err != nil {
			r.line.drain()
			return nil
		}
		if sep == ',' {
			if err := r.line.skipObjectTail(1); err != nil {
				r.line.drain()
				return nil
			}
		} else if sep != '}' {
			r.line.drain()
			return nil
		}
	}
	sep, err := r.line.skipWS()
	if err != nil {
		r.line.drain()
		return nil
	}
	if sep == ',' {
		if err := r.line.skipArrayTail(1); err != nil {
			r.line.drain()
			return nil
		}
	} else if sep != ']' {
		r.line.drain()
		return nil
	}
	next, err := r.line.skipWS()
	if err != nil || next != ',' {
		r.line.drain()
		return nil
	}
	return r.parseTopLevelKeys(r.line)
}

func (r *LyriaSSEReader) parseTopLevelKeys(line *sseLineReader) error {
	b, err := line.skipWS()
	if err != nil || b == '}' {
		return nil
	}
	_ = line.unreadByte()
	for {
		key, err := line.readShortString(64)
		if err != nil || line.expectByte(':') != nil {
			return nil
		}
		switch key {
		case "id":
			if val, err := line.readShortString(255); err == nil && val != "" {
				r.mu.Lock()
				r.requestID = val
				r.mu.Unlock()
			}
		case "model":
			if val, err := line.readShortString(255); err == nil && val != "" {
				r.mu.Lock()
				r.model = val
				r.mu.Unlock()
			}
		case "error":
			raw, err := line.captureBoundedValue(sseErrorLimit)
			if err != nil {
				return &Error{Kind: KindUpstreamFailure, Provider: r.provider}
			}
			return r.parseSSEError(raw)
		case "usage":
			if raw, err := line.captureBoundedValue(sseUsageLimit); err == nil {
				r.parseSSEUsage(raw)
			}
		case "choices":
			if r.enterChoices(line) {
				r.inAudioData = true
				return nil
			}
		default:
			if err := line.skipValue(1); err != nil {
				return nil
			}
		}
		sep, err := line.skipWS()
		if err != nil || sep != ',' {
			return nil
		}
	}
}

func (r *LyriaSSEReader) enterChoices(line *sseLineReader) bool {
	if b, err := line.skipWS(); err != nil || b != '[' {
		return false
	}
	next, err := line.skipWS()
	if err != nil || next == ']' {
		return false
	}
	if next != '{' {
		_ = line.unreadByte()
		_ = line.skipArrayTail(2)
		return false
	}
	if findObjectKey(line, 3, []string{"delta", "message"}, func() bool {
		return enterObjectAndFind(line, 4, []string{"audio"}, func() bool {
			return enterObjectAndFind(line, 5, []string{"data"}, func() bool {
				open, err := line.skipWS()
				if err == nil && open == '"' {
					return true
				}
				if err == nil {
					_ = line.unreadByte()
					_ = line.skipValue(5)
				}
				return false
			})
		})
	}) {
		return true
	}
	if sep, err := line.skipWS(); err == nil && sep == ',' {
		_ = line.skipArrayTail(2)
	}
	return false
}

func enterObjectAndFind(line *sseLineReader, depth int, keys []string, onMatch func() bool) bool {
	b, err := line.skipWS()
	if err != nil || b != '{' {
		if err == nil {
			_ = line.unreadByte()
			_ = line.skipValue(depth)
		}
		return false
	}
	return findObjectKey(line, depth, keys, onMatch)
}

func findObjectKey(line *sseLineReader, depth int, keys []string, onMatch func() bool) bool {
	next, err := line.skipWS()
	if err != nil || next == '}' {
		return false
	}
	_ = line.unreadByte()
	for {
		key, err := line.readShortString(64)
		if err != nil || line.expectByte(':') != nil {
			return false
		}
		if slices.Contains(keys, key) {
			if onMatch() {
				return true
			}
		} else if err := line.skipValue(depth); err != nil {
			return false
		}
		sep, err := line.skipWS()
		if err != nil || sep != ',' {
			return false
		}
	}
}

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
	var payload struct {
		Cost             *float64 `json:"cost"`
		PromptTokens     int64    `json:"prompt_tokens"`
		CompletionTokens int64    `json:"completion_tokens"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if payload.Cost != nil && *payload.Cost >= 0 && !math.IsNaN(*payload.Cost) && !math.IsInf(*payload.Cost, 0) {
		text := strconv.FormatFloat(*payload.Cost, 'f', 12, 64)
		r.usage.Cost = strings.TrimSuffix(strings.TrimRight(text, "0"), ".")
	}
	r.usage.Add(MeterInputTokens, UnitToken, payload.PromptTokens, "")
	r.usage.Add(MeterOutputTokens, UnitToken, payload.CompletionTokens, "")
	r.usage.Raw = append(json.RawMessage(nil), raw...)
}
