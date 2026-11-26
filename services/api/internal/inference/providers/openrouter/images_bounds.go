package openrouter

import (
	"errors"
	"io"
	"net/http"
	"strings"
)

// SDK decoding otherwise reads an unbounded provider response into memory.
// This applies only to Images API paths; chat streaming is unchanged.
type boundedImageDoer struct {
	next interface {
		Do(*http.Request) (*http.Response, error)
	}
}

func (d boundedImageDoer) Do(request *http.Request) (*http.Response, error) {
	response, err := d.next.Do(request)
	if response == nil || response.Body == nil {
		return response, err
	}
	var limit int64
	switch {
	case strings.Contains(request.URL.Path, "/images"):
		limit = 4 << 20
		if request.Method == http.MethodPost {
			limit = 72 << 20
		}
	case strings.Contains(request.URL.Path, "/audio/transcriptions"):
		limit = 16 << 20
	default:
		return response, err
	}
	response.Body = &boundedImageBody{ReadCloser: response.Body, remaining: limit}
	return response, err
}

type boundedImageBody struct {
	io.ReadCloser
	remaining int64
}

func (b *boundedImageBody) Read(p []byte) (int, error) {
	if b.remaining == 0 {
		var probe [1]byte
		n, err := b.ReadCloser.Read(probe[:])
		if n > 0 {
			return 0, errors.New("image response exceeds the byte limit")
		}
		return 0, err
	}
	if int64(len(p)) > b.remaining {
		p = p[:b.remaining]
	}
	n, err := b.ReadCloser.Read(p)
	b.remaining -= int64(n)
	return n, err
}
