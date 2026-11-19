package inference

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestLyriaSSEReaderDecodesFixtureExactBytesAndUsage(t *testing.T) {
	file, err := os.Open("providers/openrouter/testdata/lyria_sse.txt")
	if err != nil {
		t.Fatalf("open fixture: %v", err)
	}
	reader, err := NewLyriaSSEReader(file, "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader: %v", err)
	}
	defer reader.Close()

	var decoded bytes.Buffer
	buf := make([]byte, 32*1024)
	if _, err := io.CopyBuffer(&decoded, reader, buf); err != nil {
		t.Fatalf("read sse audio: %v", err)
	}

	want := append([]byte("ID3\x03\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00"), func() []byte {
		b := make([]byte, 82)
		for i := range b {
			b[i] = byte(i)
		}
		return b
	}()...)
	if !bytes.Equal(decoded.Bytes(), want) {
		t.Fatalf("decoded len=%d, want len=%d", decoded.Len(), len(want))
	}
	if reader.ContentType() != "audio/mpeg" {
		t.Fatalf("content type = %q, want audio/mpeg", reader.ContentType())
	}
	if reader.ProviderRequestID() != "gen-lyria-fixture-1" {
		t.Fatalf("provider request id = %q", reader.ProviderRequestID())
	}
	if reader.Model() != "google/lyria-3-pro-preview" {
		t.Fatalf("model = %q", reader.Model())
	}
	usage := reader.Usage()
	if usage.Cost != "0.08" {
		t.Fatalf("usage cost = %q, want 0.08", usage.Cost)
	}
	if usage.Quantity(MeterInputTokens) != 18 {
		t.Fatalf("input tokens = %d, want 18", usage.Quantity(MeterInputTokens))
	}
}

func TestLyriaSSEReaderDetectsWAVAndHandlesSingleHugeLineBoundedMemory(t *testing.T) {
	const totalRaw = 4 << 20 // 4 MiB in a single SSE JSON line
	wavHeader := []byte("RIFF\x24\x00\x00\x00WAVEfmt ")
	pr, pw := io.Pipe()
	go func() {
		defer pw.Close()
		_, _ = io.WriteString(pw, `data: {"id":"gen-big","model":"google/lyria-3-pro-preview","choices":[{"delta":{"audio":{"data":"`)
		enc := base64.NewEncoder(base64.StdEncoding, pw)
		_, _ = enc.Write(wavHeader)
		block := bytes.Repeat([]byte{0x5a}, 32*1024)
		remaining := totalRaw - len(wavHeader)
		for remaining > 0 {
			n := min(remaining, len(block))
			_, _ = enc.Write(block[:n])
			remaining -= n
		}
		_ = enc.Close()
		_, _ = io.WriteString(pw, `"}}}]}`+"\n\ndata: [DONE]\n\n")
	}()

	runtime.GC()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)

	reader, err := NewLyriaSSEReader(pr, "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader: %v", err)
	}
	defer reader.Close()
	if reader.ContentType() != "audio/wav" {
		t.Fatalf("content type = %q, want audio/wav", reader.ContentType())
	}
	n, err := io.CopyBuffer(io.Discard, reader, make([]byte, 32*1024))
	if err != nil {
		t.Fatalf("copy: %v", err)
	}
	if n != totalRaw {
		t.Fatalf("bytes = %d, want %d", n, totalRaw)
	}
	runtime.GC()
	var after runtime.MemStats
	runtime.ReadMemStats(&after)
	if after.HeapAlloc > before.HeapAlloc+(4<<20) {
		t.Fatalf("heap grew by %d bytes on single huge SSE line", after.HeapAlloc-before.HeapAlloc)
	}
}

func TestLyriaSSEReaderSurfacesUpstreamErrorWithoutLeakingText(t *testing.T) {
	raw := "data: {\"error\":{\"code\":503,\"message\":\"secret upstream stack trace\"}}\n\n"
	_, err := NewLyriaSSEReader(io.NopCloser(strings.NewReader(raw)), "openrouter", "google/lyria-3-pro-preview")
	if err == nil {
		t.Fatal("expected error for SSE error payload")
	}
	var typed *Error
	if !errors.As(err, &typed) || typed.Kind != KindUpstreamBusy {
		t.Fatalf("err = %v, want KindUpstreamBusy", err)
	}
	if strings.Contains(typed.Error(), "secret upstream") {
		t.Fatalf("leaked upstream message in Error(): %s", typed.Error())
	}
}

func TestLyriaSSEReaderStopsImmediatelyOnDONEWithoutClosingStream(t *testing.T) {
	pr, pw := io.Pipe()
	defer pw.Close()
	chunk := base64.StdEncoding.EncodeToString([]byte("ID3\x03\x00\x00\x00\x00\x00\x00mp3data"))
	go func() {
		_, _ = io.WriteString(pw, `data: {"id":"gen-done","model":"google/lyria-3-pro-preview","choices":[{"delta":{"audio":{"data":"`+chunk+`"}}}]}`+"\n\n")
		_, _ = io.WriteString(pw, "data: [DONE]\n\n")
		// Intentionally keep pw open to verify [DONE] ends the stream without EOF.
	}()

	reader, err := NewLyriaSSEReader(pr, "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader: %v", err)
	}
	defer reader.Close()

	done := make(chan error, 1)
	var out bytes.Buffer
	go func() {
		_, err := io.CopyBuffer(&out, reader, make([]byte, 32*1024))
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("copy after [DONE]: %v", err)
		}
		if out.String() != "ID3\x03\x00\x00\x00\x00\x00\x00mp3data" {
			t.Fatalf("got %q", out.String())
		}
	case <-time.After(1 * time.Second):
		t.Fatal("LyriaSSEReader hung after data: [DONE] on an open connection")
	}
}

func TestLyriaSSEReaderRejectsTruncatedTrailingBase64(t *testing.T) {
	validChunk := base64.StdEncoding.EncodeToString([]byte("ID3\x03\x00\x00\x00\x00\x00\x00ok"))
	stream := `data: {"id":"gen-trunc","choices":[{"delta":{"audio":{"data":"` + validChunk + `"}}}]}` + "\n\n" +
		`data: {"id":"gen-trunc","choices":[{"delta":{"audio":{"data":"A"}}}]}` + "\n\n" +
		"data: [DONE]\n\n"
	reader, err := NewLyriaSSEReader(io.NopCloser(strings.NewReader(stream)), "openrouter", "google/lyria-3-pro-preview")
	if err != nil {
		t.Fatalf("new reader: %v", err)
	}
	defer reader.Close()
	_, err = io.CopyBuffer(io.Discard, reader, make([]byte, 32*1024))
	if err == nil {
		t.Fatal("expected KindBadResponse on truncated 1-char base64 tail, got clean EOF")
	}
	if AsError(err).Kind != KindBadResponse {
		t.Fatalf("err = %v, want KindBadResponse", err)
	}
}
