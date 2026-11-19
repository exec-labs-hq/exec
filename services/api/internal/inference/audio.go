package inference

import (
	"context"
	"time"
)

const (
	// AudioCallBudget is the upstream deadline for audio generation and transcription.
	// The desktop client applies a 240s deadline so the gateway settles before client timeout.
	AudioCallBudget = 210 * time.Second

	// MaxTranscribeAudioBytes caps uploaded audio for POST /v1/media/transcribe (25 MiB).
	MaxTranscribeAudioBytes = 25 << 20

	// MaxTranscribeDurationSeconds caps one transcription call to 10 minutes.
	MaxTranscribeDurationSeconds = 600

	// MaxAudioReferenceBytes caps each decoded voice reference clip.
	MaxAudioReferenceBytes = 5 << 20

	maxAudioPromptChars       = 2000
	maxVoiceTextChars         = 5000
	maxVoiceInstructionsChars = 1000
	maxAudioReferences        = 3
)

var audioCallBudget = AudioCallBudget

type AudioParams struct {
	LengthS      *int     `json:"length_s,omitempty"`
	Instrumental *bool    `json:"instrumental,omitempty"`
	Voice        string   `json:"voice,omitempty"`
	Speed        *float64 `json:"speed,omitempty"`
	Instructions string   `json:"instructions,omitempty"`
}

type AudioReference struct {
	MediaType string `json:"media_type"`
	B64       string `json:"b64"`
}

type AudioRequest struct {
	Kind            MediaKind        `json:"kind"`
	Model           string           `json:"model"`
	Prompt          string           `json:"prompt,omitempty"`
	Text            string           `json:"text,omitempty"`
	Params          AudioParams      `json:"params,omitempty"`
	InputReferences []AudioReference `json:"input_references,omitempty"`
}

type TranscribeRequest struct {
	Model    string `json:"model"`
	Language string `json:"language,omitempty"`
	Format   string `json:"format"`
	Audio    []byte `json:"-"`
}

type TranscribeWord struct {
	StartMS int64  `json:"start_ms"`
	EndMS   int64  `json:"end_ms"`
	Text    string `json:"text"`
}

type TranscribeResult struct {
	ProviderRequestID string
	Model             string
	Language          string
	DurationS         float64
	Words             []TranscribeWord
	Usage             Usage
}

type TranscribeResponse struct {
	Language  string           `json:"language"`
	DurationS float64          `json:"duration_s"`
	Words     []TranscribeWord `json:"words"`
}

func callAudioProvider(ctx context.Context, provider AudioGenerator, request AudioRequest) (stream AudioStream, err error) {
	defer func() {
		if recover() != nil {
			err = &Error{Kind: KindInternal}
		}
	}()
	return provider.GenerateAudio(ctx, request)
}

func callTranscribeProvider(ctx context.Context, provider Transcriber, request TranscribeRequest) (result TranscribeResult, err error) {
	defer func() {
		if recover() != nil {
			err = &Error{Kind: KindInternal}
		}
	}()
	return provider.Transcribe(ctx, request)
}
