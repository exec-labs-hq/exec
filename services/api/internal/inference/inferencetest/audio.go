package inferencetest

import (
	"bytes"
	"context"
	"encoding/binary"
	"io"

	"github.com/exec/api/internal/inference"
)

// Audio is a focused audio generation, transcription, and media catalog fake.
type Audio struct {
	Catalog        func(context.Context, inference.MediaKind) ([]inference.MediaModel, error)
	Generate       func(context.Context, inference.AudioRequest) (inference.AudioStream, error)
	TranscribeFunc func(context.Context, inference.TranscribeRequest) (inference.TranscribeResult, error)
}

func (p *Audio) MediaModels(ctx context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
	if p.Catalog == nil {
		return nil, errNotConfigured
	}
	return p.Catalog(ctx, kind)
}

func (p *Audio) GenerateAudio(ctx context.Context, req inference.AudioRequest) (inference.AudioStream, error) {
	if p.Generate == nil {
		return nil, errNotConfigured
	}
	return p.Generate(ctx, req)
}

func (p *Audio) Transcribe(ctx context.Context, req inference.TranscribeRequest) (inference.TranscribeResult, error) {
	if p.TranscribeFunc == nil {
		return inference.TranscribeResult{}, errNotConfigured
	}
	return p.TranscribeFunc(ctx, req)
}

type fakeAudioStream struct {
	reader      io.Reader
	closer      io.Closer
	contentType string
	model       string
	requestID   string
	usage       inference.Usage
	tailErr     error
	done        bool
}

func NewAudioStream(contentType, model, requestID string, data []byte, usage inference.Usage, tailErr error) inference.AudioStream {
	return &fakeAudioStream{
		reader: bytes.NewReader(data), contentType: contentType, model: model,
		requestID: requestID, usage: usage, tailErr: tailErr,
	}
}

func NewReaderAudioStream(contentType, model, requestID string, rc io.ReadCloser) inference.AudioStream {
	return &fakeAudioStream{reader: rc, closer: rc, contentType: contentType, model: model, requestID: requestID}
}

func (s *fakeAudioStream) Read(p []byte) (int, error) {
	if s.done {
		if s.tailErr != nil {
			return 0, s.tailErr
		}
		return 0, io.EOF
	}
	n, err := s.reader.Read(p)
	if err == io.EOF {
		s.done = true
		if s.tailErr != nil {
			return n, s.tailErr
		}
	}
	return n, err
}

func (s *fakeAudioStream) Close() error {
	if s.closer != nil {
		return s.closer.Close()
	}
	return nil
}

func (s *fakeAudioStream) ContentType() string       { return s.contentType }
func (s *fakeAudioStream) Model() string             { return s.model }
func (s *fakeAudioStream) ProviderRequestID() string { return s.requestID }
func (s *fakeAudioStream) Usage() inference.Usage    { return s.usage }

type syntheticAudioStream struct {
	contentType string
	model       string
	requestID   string
	remaining   int64
	headerSent  bool
}

// NewSyntheticAudioStream streams totalBytes of constant memory audio data for heap-bound tests.
func NewSyntheticAudioStream(contentType, model, requestID string, totalBytes int64) inference.AudioStream {
	return &syntheticAudioStream{contentType: contentType, model: model, requestID: requestID, remaining: totalBytes}
}

func (s *syntheticAudioStream) Read(p []byte) (int, error) {
	if s.remaining <= 0 {
		return 0, io.EOF
	}
	n := int(min(int64(len(p)), s.remaining))
	for i := 0; i < n; i++ {
		p[i] = 0x55
	}
	if !s.headerSent && n >= 4 {
		copy(p[:4], "ID3\x03")
		s.headerSent = true
	}
	s.remaining -= int64(n)
	return n, nil
}
func (s *syntheticAudioStream) Close() error              { return nil }
func (s *syntheticAudioStream) ContentType() string       { return s.contentType }
func (s *syntheticAudioStream) Model() string             { return s.model }
func (s *syntheticAudioStream) ProviderRequestID() string { return s.requestID }
func (s *syntheticAudioStream) Usage() inference.Usage    { return inference.Usage{Cost: "0.08"} }

func fp(v float64) *float64 { return &v }

func MusicModel() inference.MediaModel {
	return inference.MediaModel{
		Ref: "google/lyria-3-pro-preview", Name: "Lyria 3 Pro Preview", Maker: "Google", Kind: inference.MediaKindMusic,
		Params: map[string]inference.MediaParameter{
			"length_s":     {Type: "range", Min: fp(5), Max: fp(180), Default: "60"},
			"instrumental": {Type: "boolean", Default: "true"},
		},
		Price: inference.MediaPrice{Unit: "song", RateUSD: "0.08", RateUnit: "song", Estimate: "exact"},
	}
}

func VoiceModel() inference.MediaModel {
	return inference.MediaModel{
		Ref: "google/gemini-3.8-flash-tts", Name: "Gemini 3.8 Flash TTS", Maker: "Google", Kind: inference.MediaKindVoice,
		Params: map[string]inference.MediaParameter{
			"voice":        {Type: "enum", Values: []string{"Kore", "Puck", "Zephyr"}, Default: "Kore"},
			"speed":        {Type: "range", Min: fp(0.5), Max: fp(2.0), Default: "1"},
			"instructions": {Type: "text"},
		},
		Price: inference.MediaPrice{Unit: "character", RateUSD: "0.0000275", RateUnit: "character", Estimate: "estimated"},
	}
}

func TranscribeModel() inference.MediaModel {
	return inference.MediaModel{
		Ref: "openai/whisper-large-v3", Name: "Whisper Large V3", Maker: "OpenAI", Kind: inference.MediaKindTranscribe,
		Params: map[string]inference.MediaParameter{},
		Price:  inference.MediaPrice{Unit: "second", RateUSD: "0.0000075", RateUnit: "second", Estimate: "exact"},
	}
}

// SilentWAV returns a valid mono 16 kHz 16-bit PCM WAV of durationSec seconds.
func SilentWAV(durationSec int) []byte {
	dataBytes := uint32(16000 * 2 * durationSec)
	buf := make([]byte, 44+dataBytes)
	copy(buf[0:4], "RIFF")
	binary.LittleEndian.PutUint32(buf[4:8], 36+dataBytes)
	copy(buf[8:16], "WAVEfmt ")
	binary.LittleEndian.PutUint32(buf[16:20], 16)
	binary.LittleEndian.PutUint16(buf[20:22], 1)
	binary.LittleEndian.PutUint16(buf[22:24], 1)
	binary.LittleEndian.PutUint32(buf[24:28], 16000)
	binary.LittleEndian.PutUint32(buf[28:32], 32000)
	binary.LittleEndian.PutUint16(buf[32:34], 2)
	binary.LittleEndian.PutUint16(buf[34:36], 16)
	copy(buf[36:40], "data")
	binary.LittleEndian.PutUint32(buf[40:44], dataBytes)
	return buf
}
