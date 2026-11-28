package clerkwebhooks

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/exec/api/internal/appactivity"
	"github.com/exec/api/internal/db"
	"github.com/exec/api/internal/users"
)

// ErrInvalidPayload marks a decodable-but-unusable event. The HTTP boundary
// answers 400 so Svix reports the delivery as failed rather than silently
// dropping a real state change.
var ErrInvalidPayload = errors.New("invalid_payload")

// Store is the transactional seam. Delivery deduplication and the mirror
// mutation must commit together: if they could not, a crash between them would
// either lose the change or let a redelivery apply it twice.
type Store interface {
	InTx(ctx context.Context, fn func(db.Querier) error) error
}

// Processor applies verified Clerk lifecycle events to the Postgres user mirror.
type Processor struct{ store Store }

// NewProcessor builds the dispatcher over a transactional store.
func NewProcessor(store Store) *Processor { return &Processor{store: store} }

// Process applies one verified delivery.
//
// The whole dispatch runs inside one transaction that starts by claiming the
// Svix delivery ID. A duplicate claim commits as a no-op, which is what makes
// replay safe without any application-level bookkeeping.
func (p *Processor) Process(ctx context.Context, svixID, eventType string, data json.RawMessage) error {
	normalized := strings.TrimSpace(eventType)
	if !supported(normalized) {
		// Unknown events are not recorded, preserving the ability to process a
		// future redelivery once a handler exists.
		return nil
	}
	if strings.TrimSpace(svixID) == "" {
		return ErrInvalidPayload
	}
	return p.store.InTx(ctx, func(tx db.Querier) error {
		claimed, err := claimDelivery(ctx, tx, svixID, normalized)
		if err != nil {
			return err
		}
		if !claimed {
			return nil
		}
		return dispatch(ctx, tx, normalized, data)
	})
}

func claimDelivery(ctx context.Context, tx db.Querier, svixID, eventType string) (bool, error) {
	tag, err := tx.Exec(ctx, `INSERT INTO clerk_webhook_deliveries(svix_id,event_type)
		VALUES($1,$2) ON CONFLICT DO NOTHING`, svixID, eventType)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func supported(eventType string) bool {
	switch eventType {
	case EventUserCreated, EventUserUpdated, EventUserDeleted:
		return true
	default:
		return false
	}
}

func dispatch(ctx context.Context, tx db.Querier, eventType string, data json.RawMessage) error {
	switch eventType {
	case EventUserCreated, EventUserUpdated:
		return applyUser(ctx, tx, data)
	case EventUserDeleted:
		return applyUserDeleted(ctx, tx, data)
	default:
		return nil
	}
}

func applyUser(ctx context.Context, tx db.Querier, data json.RawMessage) error {
	var payload userPayload
	if err := json.Unmarshal(data, &payload); err != nil || payload.ID == "" {
		return ErrInvalidPayload
	}
	return users.Upsert(ctx, tx, mirrorUser(payload))
}

func applyUserDeleted(ctx context.Context, tx db.Querier, data json.RawMessage) error {
	var payload deletedPayload
	if err := json.Unmarshal(data, &payload); err != nil || payload.ID == "" {
		return ErrInvalidPayload
	}
	if err := users.MarkDeleted(ctx, tx, payload.ID); err != nil {
		return err
	}
	return appactivity.DeleteByUser(ctx, tx, payload.ID)
}
