// Package inferencetest provides in-memory inference fakes for tests of the
// Gateway and of code that calls it. It never touches the network.
package inferencetest

import (
	"context"
	"errors"
	"io"
	"sync"

	"github.com/exec/api/internal/inference"
)

var errNotConfigured = errors.New("inferencetest: behaviour not configured")

// Provider is a fake adapter. Each capability delegates to its function field;
// the last request of each kind is kept for assertions.
type Provider struct {
	ChatFunc   func(context.Context, inference.ChatRequest) (inference.ChatResponse, error)
	StreamFunc func(context.Context, inference.ChatRequest) (inference.ChatStream, error)
	DecideFunc func(context.Context, inference.DecisionRequest) (inference.DecisionResponse, error)
	ModelsFunc func(context.Context) ([]inference.Model, error)

	mu           sync.Mutex
	lastChat     inference.ChatRequest
	lastDecision inference.DecisionRequest
}

var (
	_ inference.Chatter = (*Provider)(nil)
	_ inference.Decider = (*Provider)(nil)
	_ inference.Catalog = (*Provider)(nil)
)

func (p *Provider) Chat(ctx context.Context, request inference.ChatRequest) (inference.ChatResponse, error) {
	p.mu.Lock()
	p.lastChat = request
	p.mu.Unlock()
	if p.ChatFunc == nil {
		return inference.ChatResponse{}, errNotConfigured
	}
	return p.ChatFunc(ctx, request)
}

func (p *Provider) ChatStream(ctx context.Context, request inference.ChatRequest) (inference.ChatStream, error) {
	p.mu.Lock()
	p.lastChat = request
	p.mu.Unlock()
	if p.StreamFunc == nil {
		return nil, errNotConfigured
	}
	return p.StreamFunc(ctx, request)
}

func (p *Provider) Decide(ctx context.Context, request inference.DecisionRequest) (inference.DecisionResponse, error) {
	p.mu.Lock()
	p.lastDecision = request
	p.mu.Unlock()
	if p.DecideFunc == nil {
		return inference.DecisionResponse{}, errNotConfigured
	}
	return p.DecideFunc(ctx, request)
}

func (p *Provider) Models(ctx context.Context) ([]inference.Model, error) {
	if p.ModelsFunc == nil {
		return nil, errNotConfigured
	}
	return p.ModelsFunc(ctx)
}

// LastChat returns the most recent chat request the provider received.
func (p *Provider) LastChat() inference.ChatRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastChat
}

// LastDecision returns the most recent decision request the provider received.
func (p *Provider) LastDecision() inference.DecisionRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.lastDecision
}

// Stream replays Chunks, then returns Err, or io.EOF when Err is nil.
type Stream struct {
	Chunks []inference.ChatChunk
	Err    error

	mu     sync.Mutex
	next   int
	closed bool
}

func (s *Stream) Recv() (inference.ChatChunk, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.next < len(s.Chunks) {
		chunk := s.Chunks[s.next]
		s.next++
		return chunk, nil
	}
	if s.Err != nil {
		return inference.ChatChunk{}, s.Err
	}
	return inference.ChatChunk{}, io.EOF
}

func (s *Stream) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	return nil
}

// Closed reports whether Close was called.
func (s *Stream) Closed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

// Ledger keeps entries in memory and enforces the same rules as the Postgres
// ledger: Begin before the call, Finish exactly once. Set BeginErr or FinishErr
// to simulate a database outage.
type Ledger struct {
	BeginErr  error
	FinishErr error

	mu      sync.Mutex
	order   []string
	entries map[string]*Entry
}

// Entry is one ledger row: what was known before the call, and its outcome.
type Entry struct {
	inference.LedgerEntry
	Settled bool
	Outcome inference.Outcome
}

var _ inference.Ledger = (*Ledger)(nil)

func (l *Ledger) Begin(_ context.Context, entry inference.LedgerEntry) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.BeginErr != nil {
		return l.BeginErr
	}
	if l.entries == nil {
		l.entries = map[string]*Entry{}
	}
	if _, exists := l.entries[entry.ID]; exists {
		return errors.New("inferencetest: duplicate ledger entry")
	}
	l.entries[entry.ID] = &Entry{LedgerEntry: entry}
	l.order = append(l.order, entry.ID)
	return nil
}

func (l *Ledger) Finish(_ context.Context, id string, outcome inference.Outcome) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.FinishErr != nil {
		return l.FinishErr
	}
	entry, ok := l.entries[id]
	if !ok || entry.Settled {
		return errors.New("inferencetest: ledger entry is missing or already settled")
	}
	entry.Settled, entry.Outcome = true, outcome
	return nil
}

// Entries returns copies of every entry in the order they were begun.
func (l *Ledger) Entries() []Entry {
	l.mu.Lock()
	defer l.mu.Unlock()
	out := make([]Entry, 0, len(l.order))
	for _, id := range l.order {
		out = append(out, *l.entries[id])
	}
	return out
}
