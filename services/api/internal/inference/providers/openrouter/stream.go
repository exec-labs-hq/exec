package openrouter

import (
	"context"
	"errors"
	"io"
	"sync"

	"github.com/OpenRouterTeam/go-sdk/models/components"
	"github.com/OpenRouterTeam/go-sdk/types/stream"
	"github.com/exec/api/internal/inference"
)

// errStreamTruncated marks a stream that ended before the provider finished.
var errStreamTruncated = errors.New("stream ended before the provider finished")

// chatStream adapts the SDK event stream to inference.ChatStream.
type chatStream struct {
	ctx    context.Context
	events *stream.EventStream[components.ChatStreamingResponse]
	// finished records a finish_reason. A complete stream always carries one,
	// and it is the only reliable completion signal: the pinned SDK reports a
	// dropped connection exactly like a clean end (Next false, Err nil).
	finished bool
	close    sync.Once
	closeErr error
}

// Recv returns the next meaningful chunk. Keepalive and empty chunks are
// skipped, and a provider error chunk ends the stream with a typed error. The
// stream ends with io.EOF only if the provider finished; an end without a
// finish_reason is a cut-off, reported as canceled when our context ended and
// as a network failure otherwise, so it is never metered as a success.
func (s *chatStream) Recv() (inference.ChatChunk, error) {
	for {
		if !s.events.Next() {
			return inference.ChatChunk{}, s.endError()
		}
		event := s.events.Value()
		if event == nil {
			continue
		}
		chunk := event.Data
		if chunk.Error != nil {
			return inference.ChatChunk{}, streamError(chunk.Error)
		}
		out := inference.ChatChunk{ID: chunk.ID, Model: chunk.Model}
		if len(chunk.Choices) > 0 {
			choice := chunk.Choices[0]
			if content, ok := choice.Delta.Content.Get(); ok && content != nil {
				out.Delta = *content
			}
			if choice.FinishReason != nil {
				out.FinishReason = string(*choice.FinishReason)
				s.finished = true
			}
		}
		if chunk.Usage != nil {
			usage := chatUsage(chunk.Usage)
			out.Usage = &usage
		}
		if out.Delta == "" && out.FinishReason == "" && out.Usage == nil {
			continue
		}
		return out, nil
	}
}

func (s *chatStream) endError() error {
	switch {
	case s.events.Err() != nil:
		return toError(s.events.Err(), nil)
	case s.ctx.Err() != nil:
		return toError(s.ctx.Err(), nil)
	case !s.finished:
		return &inference.Error{Kind: inference.KindNetwork, Provider: Name, Err: errStreamTruncated}
	default:
		return io.EOF
	}
}

func (s *chatStream) Close() error {
	s.close.Do(func() { s.closeErr = s.events.Close() })
	return s.closeErr
}

// streamError classifies an error the provider reported mid-stream, after the
// HTTP status was already 200.
func streamError(failure *components.ChatStreamChunkError) *inference.Error {
	kind := inference.KindUpstreamFailure
	if failure.Code >= 400 {
		kind = inference.KindForStatus(failure.Code)
	}
	return &inference.Error{
		Kind: kind, Provider: Name, Status: failure.Code,
		Upstream: truncate(failure.Message, maxUpstreamMessage),
	}
}
