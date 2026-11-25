package openrouter

import (
	"bytes"
	"encoding/binary"
	"io"
	"runtime"
	"testing"

	"github.com/exec/api/internal/inference"
)

func TestPCMFormatReadsDeclaredRateAndFallsBackSafely(t *testing.T) {
	cases := []struct {
		header         string
		rate, channels uint32
		ok             bool
	}{
		{"audio/pcm;rate=44100;channels=1", 44100, 1, true},
		{"audio/pcm; rate=24000; channels=2", 24000, 2, true},
		{"audio/pcm", defaultPCMRate, defaultPCMChannels, true},
		{"AUDIO/PCM;rate=abc;channels=9", defaultPCMRate, defaultPCMChannels, true},
		{"audio/pcm;rate=1;channels=0", defaultPCMRate, defaultPCMChannels, true},
		{"audio/mpeg", 0, 0, false},
		{"", 0, 0, false},
	}
	for _, c := range cases {
		rate, channels, ok := pcmFormat(c.header)
		if rate != c.rate || channels != c.channels || ok != c.ok {
			t.Errorf("pcmFormat(%q) = %d,%d,%v want %d,%d,%v", c.header, rate, channels, ok, c.rate, c.channels, c.ok)
		}
	}
}

func TestOpenPCMSpeechStreamStreamsWAVWithoutDuplicatingBuffer(t *testing.T) {
	const pcmSize = 8 << 20 // 8 MiB PCM payload
	pcm := bytes.Repeat([]byte{0x12, 0x34}, pcmSize/2)

	runtime.GC()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)

	// Pass a reader wrapping pcm; openPCMSpeechStream reads pcm once and must not
	// allocate a second 8 MiB slice when prepending the 44-byte WAV header.
	stream, err := openPCMSpeechStream(io.NopCloser(bytes.NewReader(pcm)), "google/gemini-3.8-flash-tts", "req-pcm-1", 24000, 1, inference.Usage{})
	if err != nil {
		t.Fatalf("openPCMSpeechStream: %v", err)
	}
	defer stream.Close()

	runtime.GC()
	var afterOpen runtime.MemStats
	runtime.ReadMemStats(&afterOpen)
	if afterOpen.HeapAlloc > before.HeapAlloc+(12<<20) {
		t.Fatalf("PCM buffer was duplicated in RAM: heap grew %d bytes for 8 MiB input", afterOpen.HeapAlloc-before.HeapAlloc)
	}

	var header [wavHeaderBytes]byte
	if _, err := io.ReadFull(stream, header[:]); err != nil {
		t.Fatalf("read wav header: %v", err)
	}
	if string(header[0:4]) != "RIFF" || string(header[8:12]) != "WAVE" ||
		binary.LittleEndian.Uint32(header[4:8]) != uint32(36+pcmSize) ||
		binary.LittleEndian.Uint32(header[40:44]) != uint32(pcmSize) {
		t.Fatalf("invalid wav header: %x", header)
	}
	n, err := io.CopyBuffer(io.Discard, stream, make([]byte, 32*1024))
	if err != nil || n != pcmSize {
		t.Fatalf("streamed pcm bytes = %d err = %v, want %d", n, err, pcmSize)
	}

	// Odd single-byte or empty PCM is rejected before HTTP 200 is committed.
	for _, bad := range [][]byte{nil, {0x01}} {
		if _, err := openPCMSpeechStream(io.NopCloser(bytes.NewReader(bad)), "m", "id", 24000, 1, inference.Usage{}); inference.AsError(err).Kind != inference.KindBadResponse {
			t.Fatalf("expected KindBadResponse for %d-byte PCM, got %v", len(bad), err)
		}
	}
}
