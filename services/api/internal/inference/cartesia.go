package inference

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/google/uuid"
)

type TTSRequest struct {
	Provider string     `json:"provider"`
	Model    string     `json:"model"`
	Voice    string     `json:"voice"`
	Text     string     `json:"text"`
	Format   string     `json:"format,omitempty"`
	Speed    float64    `json:"speed,omitempty"`
	Volume   float64    `json:"volume,omitempty"`
	ThreadID *uuid.UUID `json:"thread_id,omitempty"`
}

type CartesiaConfig struct {
	APIKey, Model, Voice, Version string
	URL                           string
	HTTP                          *http.Client
}

type Cartesia struct{ cfg CartesiaConfig }

func NewCartesia(cfg CartesiaConfig) *Cartesia {
	if cfg.HTTP == nil {
		cfg.HTTP = http.DefaultClient
	}
	if cfg.URL == "" {
		cfg.URL = "https://api.cartesia.ai/tts/sse"
	}
	return &Cartesia{cfg: cfg}
}

func (c *Cartesia) Open(ctx context.Context, in TTSRequest) (*http.Response, error) {
	if c.cfg.APIKey == "" {
		return nil, errors.New("Cartesia is not configured")
	}
	model := in.Model
	if model == "" {
		model = c.cfg.Model
	}
	voice := in.Voice
	if voice == "" {
		voice = c.cfg.Voice
	}
	speed := in.Speed
	if speed == 0 {
		speed = 1
	}
	volume := in.Volume
	if volume == 0 {
		volume = 1
	}
	body := map[string]any{"model_id": model, "transcript": in.Text, "voice": map[string]string{"mode": "id", "id": voice}, "output_format": map[string]any{"container": "raw", "encoding": "pcm_s16le", "sample_rate": 16000}, "generation_config": map[string]float64{"speed": speed, "volume": volume}, "stream": true}
	b, _ := json.Marshal(body)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.URL, bytes.NewReader(b))
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-API-Key", c.cfg.APIKey)
	req.Header.Set("Cartesia-Version", c.cfg.Version)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	resp, err := c.cfg.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer resp.Body.Close()
		io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("Cartesia status %d", resp.StatusCode)
	}
	return withIdleDeadline(resp), nil
}

func ParseCartesiaStream(r io.Reader, emit func([]byte) error) (int64, error) {
	s := bufio.NewScanner(r)
	s.Buffer(make([]byte, 16<<10), maxSSELineBytes)
	var total int64
	for s.Scan() {
		line := strings.TrimSuffix(s.Text(), "\r")
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var ev struct{ Type, Data, Error string }
		if json.Unmarshal([]byte(data), &ev) != nil {
			continue
		}
		switch ev.Type {
		case "chunk":
			b, err := base64.StdEncoding.DecodeString(ev.Data)
			if err != nil {
				return total, err
			}
			if err = emit(b); err != nil {
				return total, err
			}
			total += int64(len(b))
		case "done":
			return total, nil
		case "error":
			return total, errors.New("Cartesia synthesis failed")
		}
	}
	return total, s.Err()
}
