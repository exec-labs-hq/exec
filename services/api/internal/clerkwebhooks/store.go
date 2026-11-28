package clerkwebhooks

import (
	"context"

	"github.com/exec/api/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PoolStore runs each delivery in one transaction on the shared pool.
type PoolStore struct{ pool *pgxpool.Pool }

// NewPoolStore builds a Store over the shared pool.
func NewPoolStore(pool *pgxpool.Pool) *PoolStore { return &PoolStore{pool: pool} }

// InTx commits fn's work atomically, or rolls all of it back.
func (s *PoolStore) InTx(ctx context.Context, fn func(db.Querier) error) error {
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
