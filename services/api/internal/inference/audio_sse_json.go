package inference

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
)

const maxJSONNesting = 32

type sseLineReader struct {
	br   *bufio.Reader
	done bool
}

func (l *sseLineReader) readByte() (byte, error) {
	if l.done {
		return 0, io.EOF
	}
	b, err := l.br.ReadByte()
	if err != nil {
		l.done = true
		return 0, err
	}
	if b == '\n' {
		l.done = true
		return 0, io.EOF
	}
	return b, nil
}

func (l *sseLineReader) unreadByte() error {
	if l.done {
		return nil
	}
	return l.br.UnreadByte()
}

func (l *sseLineReader) drain() {
	if l.done {
		return
	}
	for {
		_, err := l.br.ReadSlice('\n')
		if err == nil || !errors.Is(err, bufio.ErrBufferFull) {
			l.done = true
			return
		}
	}
}

func (l *sseLineReader) skipWS() (byte, error) {
	for {
		b, err := l.readByte()
		if err != nil {
			return 0, err
		}
		if b != ' ' && b != '\t' && b != '\r' {
			return b, nil
		}
	}
}

func (l *sseLineReader) expectByte(want byte) error {
	b, err := l.skipWS()
	if err != nil {
		return err
	}
	if b != want {
		return errors.New("unexpected json byte")
	}
	return nil
}

func (l *sseLineReader) readShortString(limit int) (string, error) {
	if err := l.expectByte('"'); err != nil {
		return "", err
	}
	var raw bytes.Buffer
	raw.WriteByte('"')
	escaped := false
	for {
		b, err := l.readByte()
		if err != nil {
			return "", err
		}
		if raw.Len() > limit+2 {
			return "", errors.New("json string exceeds limit")
		}
		raw.WriteByte(b)
		if escaped {
			escaped = false
			continue
		}
		if b == '\\' {
			escaped = true
			continue
		}
		if b == '"' {
			break
		}
	}
	var out string
	if err := json.Unmarshal(raw.Bytes(), &out); err != nil {
		return "", err
	}
	return out, nil
}

func (l *sseLineReader) skipJSONString() error {
	escaped := false
	for {
		b, err := l.readByte()
		if err != nil {
			return err
		}
		if escaped {
			escaped = false
			continue
		}
		if b == '\\' {
			escaped = true
			continue
		}
		if b == '"' {
			return nil
		}
	}
}

func (l *sseLineReader) skipValue(depth int) error {
	if depth > maxJSONNesting {
		return errors.New("json nesting exceeded")
	}
	b, err := l.skipWS()
	if err != nil {
		return err
	}
	switch b {
	case '"':
		return l.skipJSONString()
	case '{':
		return l.skipObjectTail(depth + 1)
	case '[':
		return l.skipArrayTail(depth + 1)
	default:
		for {
			c, err := l.readByte()
			if errors.Is(err, io.EOF) {
				return nil
			}
			if err != nil {
				return err
			}
			if c == ',' || c == '}' || c == ']' || c == ' ' || c == '\t' || c == '\r' {
				_ = l.unreadByte()
				return nil
			}
		}
	}
}

func (l *sseLineReader) skipObjectTail(depth int) error {
	b, err := l.skipWS()
	if err != nil || b == '}' {
		return err
	}
	_ = l.unreadByte()
	for {
		if err := l.expectByte('"'); err != nil {
			return err
		}
		if err := l.skipJSONString(); err != nil {
			return err
		}
		if err := l.expectByte(':'); err != nil {
			return err
		}
		if err := l.skipValue(depth); err != nil {
			return err
		}
		sep, err := l.skipWS()
		if err != nil || sep == '}' {
			return err
		}
		if sep != ',' {
			return errors.New("expected ',' or '}' in json object")
		}
	}
}

func (l *sseLineReader) skipArrayTail(depth int) error {
	b, err := l.skipWS()
	if err != nil || b == ']' {
		return err
	}
	_ = l.unreadByte()
	for {
		if err := l.skipValue(depth); err != nil {
			return err
		}
		sep, err := l.skipWS()
		if err != nil || sep == ']' {
			return err
		}
		if sep != ',' {
			return errors.New("expected ',' or ']' in json array")
		}
	}
}

func (l *sseLineReader) captureBoundedValue(limit int) ([]byte, error) {
	b, err := l.skipWS()
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	write := func(c byte) error {
		if buf.Len() >= limit {
			return errors.New("json value exceeds limit")
		}
		buf.WriteByte(c)
		return nil
	}
	if err := write(b); err != nil {
		return nil, err
	}
	if b != '{' && b != '[' && b != '"' {
		for {
			c, err := l.readByte()
			if errors.Is(err, io.EOF) {
				return buf.Bytes(), nil
			}
			if err != nil {
				return nil, err
			}
			if c == ',' || c == '}' || c == ']' || c == ' ' || c == '\t' || c == '\r' {
				_ = l.unreadByte()
				return buf.Bytes(), nil
			}
			if err := write(c); err != nil {
				return nil, err
			}
		}
	}
	inString, escaped := b == '"', false
	depth := 0
	if b == '{' || b == '[' {
		depth = 1
	}
	for inString || depth > 0 {
		c, err := l.readByte()
		if err != nil {
			return nil, err
		}
		if err := write(c); err != nil {
			return nil, err
		}
		if inString {
			if escaped {
				escaped = false
			} else if c == '\\' {
				escaped = true
			} else if c == '"' {
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case '{', '[':
			depth++
			if depth > maxJSONNesting {
				return nil, errors.New("json nesting exceeded")
			}
		case '}', ']':
			depth--
		}
	}
	return buf.Bytes(), nil
}
