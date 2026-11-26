package inference

import "bytes"

func (r *LyriaSSEReader) finishAudioLine() error {
	for range 2 {
		sep, err := r.line.skipWS()
		if err != nil {
			return r.truncatedLineErr(err)
		}
		if sep == ',' {
			if err := r.line.skipObjectTail(1); err != nil {
				return r.truncatedLineErr(err)
			}
		} else if sep != '}' {
			return &Error{Kind: KindBadResponse, Provider: r.provider}
		}
	}
	sep, err := r.line.skipWS()
	if err != nil {
		return r.truncatedLineErr(err)
	}
	if sep == ',' {
		if err := r.consumeChoiceTail(r.line); err != nil {
			return err
		}
	} else if sep != '}' {
		return &Error{Kind: KindBadResponse, Provider: r.provider}
	}
	sep, err = r.line.skipWS()
	if err != nil {
		return r.truncatedLineErr(err)
	}
	if sep == ',' {
		if err := r.line.skipArrayTail(1); err != nil {
			return r.truncatedLineErr(err)
		}
	} else if sep != ']' {
		return &Error{Kind: KindBadResponse, Provider: r.provider}
	}
	next, err := r.line.skipWS()
	if err != nil {
		return r.truncatedLineErr(err)
	}
	if next == '}' {
		r.line.drain()
		return nil
	}
	if next != ',' {
		return &Error{Kind: KindBadResponse, Provider: r.provider}
	}
	if err := r.parseTopLevelKeys(r.line); err != nil {
		return err
	}
	r.line.drain()
	return nil
}

func (r *LyriaSSEReader) parseTopLevelKeys(line *sseLineReader) error {
	b, err := line.skipWS()
	if err != nil {
		return r.truncatedLineErr(err)
	}
	if b == '}' {
		return nil
	}
	_ = line.unreadByte()
	for {
		key, err := line.readShortString(64)
		if err != nil {
			return r.truncatedLineErr(err)
		}
		if err := line.expectByte(':'); err != nil {
			return r.truncatedLineErr(err)
		}
		switch key {
		case "id":
			if val, ok, err := readOptionalShortString(line, 255); err != nil {
				return r.truncatedLineErr(err)
			} else if ok && val != "" {
				r.mu.Lock()
				r.requestID = val
				r.mu.Unlock()
			}
		case "model":
			if val, ok, err := readOptionalShortString(line, 255); err != nil {
				return r.truncatedLineErr(err)
			} else if ok && val != "" {
				r.mu.Lock()
				r.model = val
				r.mu.Unlock()
			}
		case "error":
			raw, err := line.captureBoundedValue(sseErrorLimit)
			if err != nil {
				return &Error{Kind: KindUpstreamFailure, Provider: r.provider}
			}
			if !bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
				return r.parseSSEError(raw)
			}
		case "usage":
			raw, err := line.captureBoundedValue(sseUsageLimit)
			if err != nil {
				return r.truncatedLineErr(err)
			}
			r.parseSSEUsage(raw)
		case "choices":
			entered, err := r.enterChoices(line)
			if err != nil {
				return err
			}
			if entered {
				r.inAudioData = true
				return nil
			}
		default:
			if err := line.skipValue(1); err != nil {
				return r.truncatedLineErr(err)
			}
		}
		sep, err := line.skipWS()
		if err != nil {
			return r.truncatedLineErr(err)
		}
		if sep == '}' {
			return nil
		}
		if sep != ',' {
			return &Error{Kind: KindBadResponse, Provider: r.provider}
		}
	}
}

func (r *LyriaSSEReader) enterChoices(line *sseLineReader) (bool, error) {
	b, err := line.skipWS()
	if err != nil {
		return false, r.truncatedLineErr(err)
	}
	if b != '[' {
		_ = line.unreadByte()
		if err := line.skipValue(1); err != nil {
			return false, r.truncatedLineErr(err)
		}
		return false, nil
	}
	next, err := line.skipWS()
	if err != nil {
		return false, r.truncatedLineErr(err)
	}
	if next == ']' {
		return false, nil
	}
	if next != '{' {
		_ = line.unreadByte()
		if err := line.skipArrayTail(2); err != nil {
			return false, r.truncatedLineErr(err)
		}
		return false, nil
	}
	entered, err := r.scanChoiceObject(line)
	if err != nil || entered {
		return entered, err
	}
	sep, err := line.skipWS()
	if err != nil {
		return false, r.truncatedLineErr(err)
	}
	if sep == ',' {
		if err := line.skipArrayTail(2); err != nil {
			return false, r.truncatedLineErr(err)
		}
		return false, nil
	}
	if sep != ']' {
		return false, &Error{Kind: KindBadResponse, Provider: r.provider}
	}
	return false, nil
}

func (r *LyriaSSEReader) scanChoiceObject(line *sseLineReader) (bool, error) {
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
		if err != nil {
			return false, r.truncatedLineErr(err)
		}
		if err := line.expectByte(':'); err != nil {
			return false, r.truncatedLineErr(err)
		}
		switch key {
		case "delta", "message":
			entered, err := r.enterDeltaAudio(line)
			if err != nil || entered {
				return entered, err
			}
		case "finish_reason":
			if err := r.readFinishReason(line); err != nil {
				return false, err
			}
		default:
			if err := line.skipValue(3); err != nil {
				return false, r.truncatedLineErr(err)
			}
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

func (r *LyriaSSEReader) consumeChoiceTail(line *sseLineReader) error {
	_, err := r.scanChoiceObject(line)
	return err
}
