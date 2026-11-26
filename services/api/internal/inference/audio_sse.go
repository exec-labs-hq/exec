package inference

import (
	"bufio"
	"encoding/base64"
	"errors"
	"io"
	"strings"
	"sync"
)

const (
	sseReadBufSize  = 32 * 1024
	sseB64ChunkSize = 4096
	sseUsageLimit   = 16 << 10
	sseErrorLimit   = 8 << 10
)

// LyriaSSEReader incrementally decodes base64 audio chunks from an OpenRouter
// chat-completions SSE stream with O(1) bounded memory (~40 KiB), even if an
// entire song arrives on a single SSE data line.
type LyriaSSEReader struct {
	body        io.ReadCloser
	br          *bufio.Reader
	provider    string
	contentType string

	line        *sseLineReader
	inAudioData bool
	b64Carry    [4]byte
	b64CarryLen int
	b64Scratch  [sseB64ChunkSize]byte
	decScratch  [sseB64ChunkSize]byte
	pending     []byte
	eof         bool
	sawDone     bool
	sawFinish   bool
	finishErr   error

	mu        sync.Mutex
	requestID string
	model     string
	usage     Usage
}

type acceptedAudioError struct {
	err       *Error
	requestID string
	model     string
	usage     Usage
}

func (e *acceptedAudioError) Error() string { return e.err.Error() }
func (e *acceptedAudioError) Unwrap() error { return e.err }

func NewLyriaSSEReader(body io.ReadCloser, provider, model string) (*LyriaSSEReader, error) {
	r := &LyriaSSEReader{
		body:     body,
		br:       bufio.NewReaderSize(body, sseReadBufSize),
		provider: provider,
		model:    model,
	}
	first := make([]byte, 4096)
	n, err := r.readAudio(first)
	if err != nil && !errors.Is(err, io.EOF) {
		_ = body.Close()
		return nil, r.openError(err)
	}
	if n == 0 {
		_ = body.Close()
		return nil, r.openError(&Error{Kind: KindBadResponse, Provider: provider})
	}
	r.contentType = DetectAudioContentType(first[:n])
	if !IsSupportedOutputAudioContentType(r.contentType) {
		_ = body.Close()
		return nil, r.openError(&Error{Kind: KindBadResponse, Provider: provider})
	}
	r.pending = append([]byte(nil), first[:n]...)
	return r, nil
}

func (r *LyriaSSEReader) openError(err error) error {
	typed := AsError(err)
	if typed.Provider == "" {
		typed.Provider = r.provider
	}
	return &acceptedAudioError{
		err:       typed,
		requestID: r.ProviderRequestID(),
		model:     r.Model(),
		usage:     r.Usage(),
	}
}

func (r *LyriaSSEReader) ContentType() string { return r.contentType }
func (r *LyriaSSEReader) Close() error        { return r.body.Close() }

func (r *LyriaSSEReader) Model() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.model
}

func (r *LyriaSSEReader) ProviderRequestID() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.requestID
}

func (r *LyriaSSEReader) Usage() Usage {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := r.usage
	out.Meters = append([]Meter(nil), r.usage.Meters...)
	return out
}

func (r *LyriaSSEReader) Read(p []byte) (int, error) {
	if len(r.pending) > 0 {
		n := copy(p, r.pending)
		r.pending = r.pending[n:]
		return n, nil
	}
	return r.readAudio(p)
}

func (r *LyriaSSEReader) readAudio(p []byte) (int, error) {
	for {
		if len(r.pending) > 0 {
			n := copy(p, r.pending)
			r.pending = r.pending[n:]
			return n, nil
		}
		if r.eof {
			return 0, io.EOF
		}
		if r.inAudioData {
			n, err := r.decodeAudioChunk(p)
			if n > 0 || err != nil {
				return n, err
			}
			continue
		}
		if err := r.advanceToAudioOrEOF(); err != nil {
			return 0, err
		}
	}
}

func (r *LyriaSSEReader) decodeAudioChunk(p []byte) (int, error) {
	maxB64 := min(len(r.b64Scratch), ((len(p)/3)*4)+4)
	if maxB64 < 4 {
		maxB64 = 4
	}
	filled := copy(r.b64Scratch[:], r.b64Carry[:r.b64CarryLen])
	r.b64CarryLen = 0
	stringEnded := false
	for filled < maxB64 {
		b, err := r.line.readByte()
		if err != nil {
			return 0, &Error{Kind: KindBadResponse, Provider: r.provider, Err: err}
		}
		if b == '"' {
			stringEnded = true
			break
		}
		if b == '\\' {
			esc, err := r.line.readByte()
			if err != nil {
				return 0, &Error{Kind: KindBadResponse, Provider: r.provider, Err: err}
			}
			if esc != '/' {
				continue
			}
			b = '/'
		}
		if b == ' ' || b == '\t' || b == '\r' || b == '\n' {
			continue
		}
		r.b64Scratch[filled] = b
		filled++
	}
	usable := filled - (filled % 4)
	if rem := filled - usable; rem > 0 {
		copy(r.b64Carry[:], r.b64Scratch[usable:filled])
		r.b64CarryLen = rem
	}
	var decodedN int
	if usable > 0 {
		n, err := base64.StdEncoding.Decode(r.decScratch[:], r.b64Scratch[:usable])
		if err != nil {
			return 0, &Error{Kind: KindBadResponse, Provider: r.provider, Err: err}
		}
		decodedN = n
	}
	if stringEnded {
		r.inAudioData = false
		if err := r.finishAudioLine(); err != nil {
			return 0, err
		}
	}
	if decodedN == 0 {
		return 0, nil
	}
	copied := copy(p, r.decScratch[:decodedN])
	if copied < decodedN {
		r.pending = append(r.pending[:0], r.decScratch[copied:decodedN]...)
	}
	return copied, nil
}

func (r *LyriaSSEReader) advanceToAudioOrEOF() error {
	for {
		prefix, err := r.br.Peek(5)
		if errors.Is(err, io.EOF) && len(prefix) == 0 {
			if r.finishErr != nil {
				return r.finishErr
			}
			if !r.sawDone && !r.sawFinish {
				return &Error{Kind: KindNetwork, Provider: r.provider, Err: io.ErrUnexpectedEOF}
			}
			return r.finishEOF()
		}
		if err != nil && !errors.Is(err, io.EOF) && !errors.Is(err, bufio.ErrBufferFull) {
			return r.classifyReadErr(err)
		}
		if !strings.HasPrefix(string(prefix), "data:") {
			(&sseLineReader{br: r.br}).drain()
			continue
		}
		_, _ = r.br.Discard(5)
		line := &sseLineReader{br: r.br}
		first, err := line.skipWS()
		if errors.Is(err, io.EOF) {
			continue
		}
		if err != nil {
			return r.classifyReadErr(err)
		}
		if first == '[' {
			word, _ := line.captureBoundedValue(16)
			closing, cerr := line.skipWS()
			line.drain()
			if cerr == nil && closing == ']' && string(word) == "DONE" {
				if r.finishErr != nil {
					return r.finishErr
				}
				r.sawDone = true
				return r.finishEOF()
			}
			continue
		}
		if first != '{' {
			line.drain()
			continue
		}
		r.line = line
		if err := r.parseTopLevelKeys(line); err != nil {
			return err
		}
		if r.inAudioData {
			return nil
		}
		line.drain()
	}
}

func (r *LyriaSSEReader) finishEOF() error {
	r.eof = true
	if r.b64CarryLen > 0 {
		raw := string(r.b64Carry[:r.b64CarryLen])
		r.b64CarryLen = 0
		tail, err := base64.RawStdEncoding.DecodeString(raw)
		if err != nil {
			return &Error{Kind: KindBadResponse, Provider: r.provider, Err: err}
		}
		if len(tail) > 0 {
			r.pending = append(r.pending, tail...)
		}
	}
	return nil
}

func (r *LyriaSSEReader) classifyReadErr(err error) error {
	typed := AsError(err)
	if typed.Kind == KindCanceled || typed.Kind == KindTimeout {
		typed.Provider = r.provider
		return typed
	}
	return &Error{Kind: KindNetwork, Provider: r.provider, Err: err}
}
