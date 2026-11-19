package voicepreview

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

type fakeOpts struct {
	chunks   [][]byte
	noSetup  bool
	garbage  bool
	hang     bool
	binary   bool
	received chan map[string]any
	key      *atomic.Value
	mime     string // inlineData mimeType; default audio/pcm;rate=24000
	rawData  string // raw inlineData.data, overrides chunks
	errAt    string // "setup" or "turn": send a structured provider error
}

func fakeLive(t *testing.T, o *fakeOpts, hits *atomic.Int32) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if o.key != nil {
			o.key.Store(r.Header.Get("x-goog-api-key"))
		}
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		defer c.CloseNow()
		ctx := r.Context()
		read := func() map[string]any {
			_, b, err := c.Read(ctx)
			if err != nil {
				return nil
			}
			var m map[string]any
			_ = json.Unmarshal(b, &m)
			return m
		}
		send := func(s string) {
			typ := websocket.MessageText
			if o.binary {
				typ = websocket.MessageBinary
			}
			_ = c.Write(ctx, typ, []byte(s))
		}
		if o.received != nil {
			o.received <- read()
		} else {
			read()
		}
		if o.garbage {
			send("not json")
			return
		}
		if o.hang {
			<-ctx.Done()
			return
		}
		if o.errAt == "setup" {
			send(`{"error":{"code":429,"message":"quota secret-detail"}}`)
			<-ctx.Done()
			return
		}
		if !o.noSetup {
			send(`{"setupComplete":{}}`)
		}
		if o.received != nil {
			o.received <- read()
		} else {
			read()
		}
		mime := o.mime
		if mime == "" {
			mime = "audio/pcm;rate=24000"
		}
		if o.errAt == "turn" {
			send(`{"error":{"code":500,"message":"boom secret-detail"}}`)
			<-ctx.Done()
			return
		}
		if o.rawData != "" {
			send(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"` + mime + `","data":"` + o.rawData + `"}}]}}}`)
		}
		for _, ch := range o.chunks {
			send(`{"serverContent":{"modelTurn":{"parts":[{"inlineData":{"mimeType":"` + mime + `","data":"` + base64.StdEncoding.EncodeToString(ch) + `"}}]}}}`)
		}
		send(`{"serverContent":{"turnComplete":true}}`)
		time.Sleep(50 * time.Millisecond)
	}))
}

func geminiHandler(srv *httptest.Server) *Handler {
	return &Handler{Provider: "gemini", APIKey: "g-key", Model: "gemini-3.8-live",
		UpstreamURL: "ws" + strings.TrimPrefix(srv.URL, "http")}
}

func TestGeminiPreviewSetupAuthVoiceWavAndCache(t *testing.T) {
	var hits atomic.Int32
	var key atomic.Value
	o := &fakeOpts{chunks: [][]byte{{1, 2, 3, 4}, {5, 6}}, received: make(chan map[string]any, 4), key: &key, binary: true}
	srv := fakeLive(t, o, &hits)
	defer srv.Close()
	h := geminiHandler(srv)
	for i := 0; i < 2; i++ {
		rec := call(h, `{"voice":"Puck"}`, true)
		if rec.Code != 200 {
			t.Fatalf("status %d %s", rec.Code, rec.Body.String())
		}
		var out response
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		raw, _ := base64.StdEncoding.DecodeString(out.Audio)
		if out.MIME != "audio/wav" || string(raw[:4]) != "RIFF" || len(raw) != 44+6 || raw[44] != 1 || raw[49] != 6 {
			t.Fatalf("bad wav %q len %d", out.MIME, len(raw))
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("expected one session, got %d", hits.Load())
	}
	if key.Load() != "g-key" {
		t.Fatalf("api key header %v", key.Load())
	}
	setup := (<-o.received)["setup"].(map[string]any)
	gc := setup["generationConfig"].(map[string]any)
	voice := gc["speechConfig"].(map[string]any)["voiceConfig"].(map[string]any)["prebuiltVoiceConfig"].(map[string]any)["voiceName"]
	if setup["model"] != "models/gemini-3.8-live" || voice != "Puck" || gc["responseModalities"].([]any)[0] != "AUDIO" {
		t.Fatalf("bad setup %v", setup)
	}
	cc := (<-o.received)["clientContent"].(map[string]any)
	text := cc["turns"].([]any)[0].(map[string]any)["parts"].([]any)[0].(map[string]any)["text"].(string)
	if strings.Contains(text, "Baymax") || strings.Contains(text, "personal companion") || !strings.Contains(text, "Exec") {
		t.Fatalf("preview must use the shared Exec identity: %q", text)
	}
	if cc["turnComplete"] != true || !strings.Contains(text, sample) || strings.Contains(strings.ToLower(text), "never") {
		t.Fatalf("bad turn %v", cc)
	}
}

func TestGeminiVoiceCatalogAndLegacyDefault(t *testing.T) {
	if len(Voices) != 10 || Voices[0] != "Puck" {
		t.Fatalf("voices %v", Voices)
	}
	h := &Handler{Provider: "gemini", APIKey: "k", Model: "m", UpstreamURL: "ws://127.0.0.1:1"}
	if rec := call(h, `{"voice":"ash"}`, true); rec.Code != 400 {
		t.Fatalf("openai voice on gemini: %d", rec.Code)
	}
	if rec := call(h, `{"voice":"Puck"}`, false); rec.Code != 401 {
		t.Fatalf("signed out: %d", rec.Code)
	}
	if rec := call(&Handler{}, `{"voice":"Puck"}`, true); rec.Code != 400 {
		t.Fatalf("default provider must stay OpenAI: %d", rec.Code)
	}
}

func TestGeminiFailuresAreSanitizedAndNotCached(t *testing.T) {
	cases := map[string]*fakeOpts{
		"malformed": {garbage: true},
		"oversized": {chunks: [][]byte{make([]byte, maxPCMBytes+2)}},
		"empty":     {},
		"badbase64": {rawData: "!!notbase64!!"},
		"oddbytes":  {chunks: [][]byte{{1, 2, 3}}},
		"mp3":       {mime: "audio/mpeg", chunks: [][]byte{{1, 2}}},
		"rate16k":   {mime: "audio/pcm;rate=16000", chunks: [][]byte{{1, 2}}},
		"norate":    {mime: "audio/pcm", chunks: [][]byte{{1, 2}}},
	}
	for name, o := range cases {
		var hits atomic.Int32
		srv := fakeLive(t, o, &hits)
		h := geminiHandler(srv)
		rec := call(h, `{"voice":"Kore"}`, true)
		srv.Close()
		if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), "ws:") || strings.Contains(rec.Body.String(), "g-key") {
			t.Fatalf("%s: %d %s", name, rec.Code, rec.Body.String())
		}
		if h.cached("Kore") != nil {
			t.Fatalf("%s cached", name)
		}
	}
}

func TestGeminiUnreachableAndCancelledClient(t *testing.T) {
	h := &Handler{Provider: "gemini", APIKey: "k", Model: "m", UpstreamURL: "ws://127.0.0.1:1"}
	if rec := call(h, `{"voice":"Puck"}`, true); rec.Code != http.StatusBadGateway {
		t.Fatalf("unreachable: %d", rec.Code)
	}
	var hits atomic.Int32
	srv := fakeLive(t, &fakeOpts{hang: true}, &hits)
	defer srv.Close()
	h = geminiHandler(srv)
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	if _, err := h.audio(ctx, "Puck"); err == nil || time.Since(start) > 3*time.Second {
		t.Fatalf("cancel must abort promptly, err=%v after %v", err, time.Since(start))
	}
}
