package inference

import (
	"context"
	"errors"
	"io"
	"sync"
)

// ChatStream starts a streamed chat call, metered in the ledger. The caller
// must Close the stream; closing before the end records it as canceled. Recv
// must be called from one goroutine at a time; Close may be called from any.
func (g *Gateway) ChatStream(ctx context.Context, owner Owner, request ChatRequest) (ChatStream, error) {
	call, ref, provider, err := g.prepareChat(owner, request)
	if err != nil {
		return nil, err
	}
	meter, err := g.begin(ctx, owner, OperationCompletion, ref, request.Model)
	if err != nil {
		return nil, err
	}
	stream, err := provider.Chat.ChatStream(meter.ctx, call)
	if err != nil {
		failure := g.failure(ref, err)
		meter.fail(failure, "", "", false)
		meter.release()
		return nil, failure
	}
	return &meteredStream{inner: stream, gateway: g, meter: meter, ref: ref}, nil
}

// meteredStream settles its ledger entry exactly once, however the stream ends:
//
//	usage chunk           -> ok, with the provider's usage and cost
//	end without usage     -> ok, cost unknown
//	provider error        -> error, cost unknown (the call was accepted)
//	closed before the end -> canceled, cost unknown
type meteredStream struct {
	inner   ChatStream
	gateway *Gateway
	meter   *meter
	ref     ModelRef

	// mu guards what the provider has reported so far, which Close reads.
	mu        sync.Mutex
	requestID string
	model     string

	close    sync.Once
	closeErr error
}

func (s *meteredStream) Recv() (ChatChunk, error) {
	chunk, err := s.inner.Recv()
	if errors.Is(err, io.EOF) {
		s.meter.succeed(s.reported().requestID, s.reported().model, Usage{})
		return ChatChunk{}, io.EOF
	}
	if err != nil {
		failure := s.gateway.failure(s.ref, err)
		seen := s.reported()
		s.meter.fail(failure, seen.requestID, seen.model, true)
		return ChatChunk{}, failure
	}
	s.mu.Lock()
	if chunk.ID != "" {
		s.requestID = chunk.ID
	}
	if chunk.Model != "" {
		s.model = chunk.Model
	}
	s.mu.Unlock()
	if chunk.Usage != nil {
		seen := s.reported()
		s.meter.succeed(seen.requestID, seen.model, *chunk.Usage)
	}
	return chunk, nil
}

func (s *meteredStream) Close() error {
	s.close.Do(func() {
		// A no-op if the stream already settled; otherwise the consumer left early.
		seen := s.reported()
		s.meter.fail(&Error{Kind: KindCanceled, Provider: s.ref.Provider}, seen.requestID, seen.model, true)
		s.closeErr = s.inner.Close()
		s.meter.release()
	})
	return s.closeErr
}

type streamReport struct{ requestID, model string }

func (s *meteredStream) reported() streamReport {
	s.mu.Lock()
	defer s.mu.Unlock()
	return streamReport{requestID: s.requestID, model: s.model}
}
