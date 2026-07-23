package inference

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"

	"github.com/coder/websocket"
)

type DeepgramConfig struct {
	APIKey, Model, Language string
	EndpointingMS           int
	MIPOptOut               bool
	URL                     string
}
type Deepgram struct{ cfg DeepgramConfig }
type Transcript struct {
	Text       string  `json:"text"`
	Final      bool    `json:"final"`
	Confidence float64 `json:"confidence"`
}

func NewDeepgram(cfg DeepgramConfig) *Deepgram {
	if cfg.URL == "" {
		cfg.URL = "wss://api.deepgram.com/v1/listen"
	}
	return &Deepgram{cfg: cfg}
}
func (d *Deepgram) Open(ctx context.Context, model, language string, diarize, redact bool, keyterms []string) (*websocket.Conn, error) {
	if d.cfg.APIKey == "" {
		return nil, errors.New("Deepgram is not configured")
	}
	if model == "" {
		model = d.cfg.Model
	}
	if language == "" {
		language = d.cfg.Language
	}
	u, err := url.Parse(d.cfg.URL)
	if err != nil {
		return nil, err
	}
	q := u.Query()
	q.Set("model", model)
	q.Set("language", language)
	q.Set("encoding", "linear16")
	q.Set("sample_rate", "16000")
	q.Set("channels", "1")
	q.Set("interim_results", "true")
	q.Set("smart_format", "true")
	if d.cfg.EndpointingMS > 0 {
		q.Set("endpointing", strconv.Itoa(d.cfg.EndpointingMS))
	}
	if d.cfg.MIPOptOut {
		q.Set("mip_opt_out", "true")
	}
	if diarize {
		q.Set("diarize", "true")
	}
	if redact {
		q.Set("redact", "true")
	}
	for _, k := range keyterms {
		q.Add("keyterm", k)
	}
	u.RawQuery = q.Encode()
	h := http.Header{}
	h.Set("Authorization", "Token "+d.cfg.APIKey)
	conn, resp, err := websocket.Dial(ctx, u.String(), &websocket.DialOptions{HTTPHeader: h})
	if resp != nil && resp.Body != nil {
		resp.Body.Close()
	}
	return conn, err
}
func ParseDeepgramTranscript(data []byte) (Transcript, bool) {
	var v struct {
		Type        string `json:"type"`
		IsFinal     bool   `json:"is_final"`
		SpeechFinal bool   `json:"speech_final"`
		Channel     struct {
			Alternatives []struct {
				Transcript string  `json:"transcript"`
				Confidence float64 `json:"confidence"`
			} `json:"alternatives"`
		} `json:"channel"`
	}
	if json.Unmarshal(data, &v) != nil || v.Type != "Results" || len(v.Channel.Alternatives) == 0 || v.Channel.Alternatives[0].Transcript == "" {
		return Transcript{}, false
	}
	a := v.Channel.Alternatives[0]
	return Transcript{Text: a.Transcript, Final: v.IsFinal || v.SpeechFinal, Confidence: a.Confidence}, true
}
