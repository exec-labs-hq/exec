package dictation

import (
	"encoding/base64"
	"encoding/json"
	"regexp"

	"github.com/exec/api/internal/inference"
)

// Frames the desktop sends. One take is take.start, any number of take.audio, then take.end.
// take.cancel drops the take without a transcript.
const (
	frameTakeStart  = "take.start"
	frameTakeAudio  = "take.audio"
	frameTakeEnd    = "take.end"
	frameTakeCancel = "take.cancel"
)

// Frames the relay sends. A take ends with exactly one of them, and each names its take so a late
// answer to a take the desktop already gave up on can never be taken for the current one.
const (
	frameFinal = "take.final"
	frameError = "error"
)

// Error codes the desktop maps to its own copy. They are a closed set, never provider text.
const (
	codeUpstream = "upstream"
	codeTimeout  = "timeout"
	// codeKeyRejected: the person's own provider key was refused (wrong, revoked or out of credit).
	codeKeyRejected    = "key_rejected"
	codeTooLong        = "too_long"
	codeProtocol       = "protocol"
	codeAccountingBusy = "accounting_busy"
)

const (
	// inputMime is the engine's 24 kHz mono 16-bit capture format. Declaring it upstream avoids a resample.
	inputMime = "audio/pcm;rate=24000"
	// bytesPerSecond is that format's data rate, used to bound and to bill a take.
	bytesPerSecond = inference.DictationSampleRate * 2
	maxTakeIDBytes = 64
	maxFrameBytes  = 96 << 10
)

// language is a BCP-47 tag such as "hi" or "pt-BR". It is checked here because it is sent to Google.
var language = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$`)

type clientFrame struct {
	Type string `json:"type"`
	Take string `json:"take"`
	Data string `json:"data"`
}

type serverFrame struct {
	Type string `json:"type"`
	Take string `json:"take,omitempty"`
	Text string `json:"text,omitempty"`
	Code string `json:"code,omitempty"`
}

func encode(frame serverFrame) []byte {
	// An empty final has to carry text: the desktop distinguishes it from an
	// incomplete frame by checking that text is a string.
	var payload any = frame
	if frame.Type == frameFinal {
		payload = struct {
			serverFrame
			Text string `json:"text"`
		}{frame, frame.Text}
	}
	data, _ := json.Marshal(payload)
	return data
}

// decodeAudio validates one take.audio payload and returns its PCM bytes. A payload that is not
// whole 16-bit samples is refused, because the model would hear it as noise.
func decodeAudio(data string) ([]byte, bool) {
	decoded, err := base64.StdEncoding.DecodeString(data)
	if err != nil || len(decoded) == 0 || len(decoded)%2 != 0 {
		return nil, false
	}
	return decoded, true
}

// setupFrame is the upstream session setup. Turn boundaries are manual (the person's key press
// and release), so Google's own voice activity detection is off: a pause mid-sentence must not
// end the take. Transcription is the only output, so no reply is asked for.
func setupFrame(model, lang string) []byte {
	transcription := map[string]any{}
	if lang != "" {
		transcription["languageCodes"] = []string{lang}
	}
	data, _ := json.Marshal(map[string]any{"setup": map[string]any{
		"model":                   "models/" + model,
		"generationConfig":        map[string]any{"responseModalities": []string{"TEXT"}},
		"inputAudioTranscription": transcription,
		"realtimeInputConfig":     map[string]any{"automaticActivityDetection": map[string]any{"disabled": true}},
	}})
	return data
}

func activityFrame(kind string) []byte {
	data, _ := json.Marshal(map[string]any{"realtimeInput": map[string]any{kind: map[string]any{}}})
	return data
}

func audioFrame(data string) []byte {
	frame, _ := json.Marshal(map[string]any{"realtimeInput": map[string]any{
		"audio": map[string]any{"data": data, "mimeType": inputMime},
	}})
	return frame
}

// upstreamMessage is the part of a Gemini frame the relay reads. Interim transcripts are ignored:
// only the final text of a take is ever delivered, so nothing partial reaches a text field.
type upstreamMessage struct {
	Error         json.RawMessage `json:"error"`
	SetupComplete *struct{}       `json:"setupComplete"`
	ServerContent *struct {
		InputTranscription *struct {
			Text string `json:"text"`
		} `json:"inputTranscription"`
		GenerationComplete bool `json:"generationComplete"`
	} `json:"serverContent"`
}
