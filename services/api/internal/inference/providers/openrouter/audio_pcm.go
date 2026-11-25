package openrouter

import (
	"bytes"
	"encoding/binary"
	"io"
	"mime"
	"strconv"
	"strings"

	"github.com/exec/api/internal/inference"
)

const (
	// Ten minutes of 44.1 kHz mono is about 53 MB; spoken scripts are far shorter.
	maxSpeechPCMBytes  = 64 << 20
	defaultPCMRate     = 24000
	defaultPCMChannels = 1
	pcmBitsPerSample   = 16
	wavHeaderBytes     = 44
	maxPCMRate         = 192000
	maxPCMChannels     = 2
)

// pcmFormat reads the sample rate and channel count the provider declares on audio/pcm.
// OpenRouter reports them as parameters, for example "audio/pcm;rate=44100;channels=1".
func pcmFormat(contentType string) (rate, channels uint32, ok bool) {
	media, params, err := mime.ParseMediaType(contentType)
	if err != nil || !strings.EqualFold(media, "audio/pcm") {
		return 0, 0, false
	}
	rate, channels = defaultPCMRate, defaultPCMChannels
	if v, err := strconv.ParseUint(params["rate"], 10, 32); err == nil && v >= 8000 && v <= maxPCMRate {
		rate = uint32(v)
	}
	if v, err := strconv.ParseUint(params["channels"], 10, 32); err == nil && v >= 1 && v <= maxPCMChannels {
		channels = uint32(v)
	}
	return rate, channels, true
}

// wavHeader builds a canonical 44-byte WAV header for signed 16-bit little-endian PCM.
func wavHeader(pcmBytes int, rate, channels uint32) [wavHeaderBytes]byte {
	var hdr [wavHeaderBytes]byte
	copy(hdr[0:4], "RIFF")
	binary.LittleEndian.PutUint32(hdr[4:8], uint32(36+pcmBytes))
	copy(hdr[8:16], "WAVEfmt ")
	binary.LittleEndian.PutUint32(hdr[16:20], 16)
	binary.LittleEndian.PutUint16(hdr[20:22], 1)
	binary.LittleEndian.PutUint16(hdr[22:24], uint16(channels))
	binary.LittleEndian.PutUint32(hdr[24:28], rate)
	blockAlign := channels * pcmBitsPerSample / 8
	binary.LittleEndian.PutUint32(hdr[28:32], rate*blockAlign)
	binary.LittleEndian.PutUint16(hdr[32:34], uint16(blockAlign))
	binary.LittleEndian.PutUint16(hdr[34:36], pcmBitsPerSample)
	copy(hdr[36:40], "data")
	binary.LittleEndian.PutUint32(hdr[40:44], uint32(pcmBytes))
	return hdr
}

// openPCMSpeechStream reads the bounded PCM body before any HTTP status is committed,
// then streams the 44-byte WAV header + PCM payload via io.MultiReader without
// duplicating up to 64 MiB of PCM in RAM.
func openPCMSpeechStream(resp readCloser, model, requestID string, rate, channels uint32, usage inference.Usage) (inference.AudioStream, error) {
	defer resp.Close()
	pcm, err := io.ReadAll(io.LimitReader(resp, maxSpeechPCMBytes+1))
	if err != nil {
		return nil, toError(err, nil)
	}
	if len(pcm) > maxSpeechPCMBytes {
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	pcm = pcm[:len(pcm)&^1]
	if len(pcm) == 0 {
		return nil, &inference.Error{Kind: inference.KindBadResponse, Provider: Name}
	}
	hdr := wavHeader(len(pcm), rate, channels)
	return &rawAudioStream{
		reader:      io.MultiReader(bytes.NewReader(hdr[:]), bytes.NewReader(pcm)),
		closer:      io.NopCloser(bytes.NewReader(nil)),
		contentType: "audio/wav", model: model, requestID: requestID, usage: usage,
	}, nil
}

type readCloser interface {
	io.Reader
	io.Closer
}
