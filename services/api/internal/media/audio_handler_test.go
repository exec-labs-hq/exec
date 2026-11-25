package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	authmw "github.com/exec/api/internal/http/middleware"
	"github.com/exec/api/internal/inference"
	"github.com/exec/api/internal/inference/inferencetest"
)

func newAudioMediaTestServer(t *testing.T, fake *inferencetest.Audio, ledger *inferencetest.Ledger) *httptest.Server {
	t.Helper()
	reg, err := inference.NewRegistry(inference.Provider{Name: "openrouter", Audio: fake, Transcribe: fake, MediaCatalog: fake})
	if err != nil {
		t.Fatal(err)
	}
	gw, err := inference.NewGateway(inference.GatewayConfig{
		Registry:    reg,
		Policy:      inference.Policy{DefaultProvider: "openrouter", Allowed: []string{"openrouter:google/*", "openrouter:openai/*", "openrouter:elevenlabs/*"}},
		Ledger:      ledger,
		Idempotency: &inferencetest.IdempotencyStore{},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(gw.Stop)
	handler := &Handler{Service: &Service{Gateway: gw}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r = r.WithContext(authmw.WithClerkUserID(r.Context(), "verified-user"))
		switch r.URL.Path {
		case "/v1/media/audio":
			handler.Audio(w, r)
		case "/v1/media/transcribe":
			handler.Transcribe(w, r)
		case "/v1/media/models":
			handler.Models(w, r)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func TestAudioHandlerStreamReplayAndHeaders(t *testing.T) {
	var calls atomic.Int32
	ledger := &inferencetest.Ledger{}
	payload := append([]byte("ID3\x03\x00\x00\x00\x00\x00\x00"), bytes.Repeat([]byte{0x42}, 1024)...)
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
			calls.Add(1)
			return inferencetest.NewAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-http-1", payload, inference.Usage{Cost: "0.08"}, nil), nil
		},
	}
	server := newAudioMediaTestServer(t, fake, ledger)
	body := `{"kind":"music","model":"openrouter:google/lyria-3-pro-preview","prompt":"soft piano","params":{"length_s":60,"instrumental":true}}`

	// First request streams bytes with headers and no cost header.
	req, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/audio", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "audio-http-key-0001")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(resp.Body)
	resp.Body.Close()
	if err != nil || resp.StatusCode != http.StatusOK || !bytes.Equal(got, payload) {
		t.Fatalf("status=%d len=%d err=%v", resp.StatusCode, len(got), err)
	}
	genID := resp.Header.Get("X-Exec-Generation-Id")
	if resp.Header.Get("Content-Type") != "audio/mpeg" || genID == "" || resp.Header.Get("X-Exec-Model") != "openrouter:google/lyria-3-pro-preview" {
		t.Fatalf("headers = %+v", resp.Header)
	}
	if resp.Header.Get("X-Exec-Cost-Usd") != "" || resp.Header.Get("X-Cost-Usd") != "" {
		t.Fatalf("must not emit cost header: %+v", resp.Header)
	}

	// Second request with same key returns 409 already_settled with generation_id.
	req2, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/audio", strings.NewReader(body))
	req2.Header.Set("Content-Type", "application/json")
	req2.Header.Set("Idempotency-Key", "audio-http-key-0001")
	resp2, err := server.Client().Do(req2)
	if err != nil {
		t.Fatal(err)
	}
	var errBody struct {
		Error struct {
			Code         string `json:"code"`
			Message      string `json:"message"`
			GenerationID string `json:"generation_id"`
			Retryable    bool   `json:"retryable"`
		} `json:"error"`
	}
	err = json.NewDecoder(resp2.Body).Decode(&errBody)
	resp2.Body.Close()
	if err != nil || resp2.StatusCode != http.StatusConflict || errBody.Error.Code != "already_settled" || errBody.Error.GenerationID != genID || errBody.Error.Retryable {
		t.Fatalf("replay status=%d body=%+v err=%v", resp2.StatusCode, errBody, err)
	}
	if calls.Load() != 1 {
		t.Fatalf("provider called %d times", calls.Load())
	}
}

func TestAudioHandler200MBStreamingHeapBound(t *testing.T) {
	const totalBytes = 200 << 20 // 200 MiB
	ledger := &inferencetest.Ledger{}
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		Generate: func(context.Context, inference.AudioRequest) (inference.AudioStream, error) {
			return inferencetest.NewSyntheticAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-200mb", totalBytes), nil
		},
	}
	server := newAudioMediaTestServer(t, fake, ledger)

	runtime.GC()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)

	req, _ := http.NewRequest(http.MethodPost, server.URL+"/v1/media/audio",
		strings.NewReader(`{"kind":"music","model":"openrouter:google/lyria-3-pro-preview","prompt":"long symphony"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "audio-http-200mb-01")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	buf := make([]byte, 32*1024)
	var peakGrowth uint64
	var received int64
	for {
		n, rerr := resp.Body.Read(buf)
		received += int64(n)
		if received%(32<<20) < int64(len(buf)) {
			var cur runtime.MemStats
			runtime.ReadMemStats(&cur)
			if cur.HeapAlloc > before.HeapAlloc {
				if growth := cur.HeapAlloc - before.HeapAlloc; growth > peakGrowth {
					peakGrowth = growth
				}
			}
		}
		if errors.Is(rerr, io.EOF) {
			break
		}
		if rerr != nil {
			t.Fatalf("read 200MB stream: %v", rerr)
		}
	}
	if received != totalBytes {
		t.Fatalf("received=%d, want %d", received, totalBytes)
	}
	runtime.GC()
	var after runtime.MemStats
	runtime.ReadMemStats(&after)
	var netGrowth uint64
	if after.HeapAlloc > before.HeapAlloc {
		netGrowth = after.HeapAlloc - before.HeapAlloc
	}
	if netGrowth >= 8<<20 || peakGrowth >= 8<<20 {
		t.Fatalf("heap grew too much on 200 MiB stream: net=%d bytes peak=%d bytes (limit < 8 MiB)", netGrowth, peakGrowth)
	}
	t.Logf("200 MiB stream heap growth: net=%d KiB peak=%d KiB", netGrowth/1024, peakGrowth/1024)
}

func TestAudioHandlerClientDisconnectCancelsUpstreamAndSettles(t *testing.T) {
	ledger := &inferencetest.Ledger{}
	upstreamCanceled := make(chan struct{}, 1)
	fake := &inferencetest.Audio{
		Catalog: func(_ context.Context, kind inference.MediaKind) ([]inference.MediaModel, error) {
			return []inference.MediaModel{inferencetest.MusicModel()}, nil
		},
		Generate: func(ctx context.Context, _ inference.AudioRequest) (inference.AudioStream, error) {
			pr, pw := io.Pipe()
			go func() {
				_, _ = pw.Write(append([]byte("ID3\x03\x00\x00"), bytes.Repeat([]byte{1}, 64*1024)...))
				<-ctx.Done()
				upstreamCanceled <- struct{}{}
				_ = pw.CloseWithError(ctx.Err())
			}()
			return inferencetest.NewReaderAudioStream("audio/mpeg", "google/lyria-3-pro-preview", "gen-disc", pr), nil
		},
	}
	server := newAudioMediaTestServer(t, fake, ledger)
	reqCtx, cancel := context.WithCancel(context.Background())
	req, _ := http.NewRequestWithContext(reqCtx, http.MethodPost, server.URL+"/v1/media/audio",
		strings.NewReader(`{"kind":"music","model":"openrouter:google/lyria-3-pro-preview","prompt":"disconnect test"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", "audio-http-disc-001")
	resp, err := server.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	head := make([]byte, 64)
	if _, err := io.ReadFull(resp.Body, head); err != nil {
		t.Fatal(err)
	}
	cancel()
	resp.Body.Close()

	select {
	case <-upstreamCanceled:
	case <-time.After(3 * time.Second):
		t.Fatal("upstream context was not canceled on client disconnect")
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		entries := ledger.Entries()
		if len(entries) == 1 && entries[0].Settled {
			if entries[0].Outcome.Status != inference.OutcomePartial {
				t.Fatalf("settled status = %q, want partial", entries[0].Outcome.Status)
			}
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("ledger did not settle after client disconnect: %+v", ledger.Entries())
}
