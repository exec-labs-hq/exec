package openrouter

import (
	"io"
	"strings"
	"testing"
)

type imageBodySpy struct {
	io.Reader
	closed bool
}

func (s *imageBodySpy) Close() error { s.closed = true; return nil }

func TestCanvasImagesResponseBodyBoundAndClose(t *testing.T) {
	for _, test := range []struct {
		body string
		fail bool
	}{{"abcd", false}, {"abcde", true}} {
		t.Run(test.body, func(t *testing.T) {
			upstream := &imageBodySpy{Reader: strings.NewReader(test.body)}
			body := &boundedImageBody{ReadCloser: upstream, remaining: 4}
			data, err := io.ReadAll(body)
			if string(data) != "abcd" || (err != nil) != test.fail {
				t.Fatalf("bounded read=%q err=%v", data, err)
			}
			if err := body.Close(); err != nil || !upstream.closed {
				t.Fatalf("provider body was not closed: %v", err)
			}
		})
	}
}
