// Package db owns database client construction for the Exec API service.
//
// Two database surfaces are exposed intentionally: pgxpool for direct SQL,
// health checks, and future high-throughput ingestion paths; GORM for ordinary
// ORM-backed product tables. Both are initialized once and shared by handlers.
package db

import (
	"context"
	"database/sql"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

type Handles struct {
	Pool *pgxpool.Pool
	ORM  *gorm.DB
}

// Querier is the read/write surface shared by a pgx pool and a pgx transaction.
//
// It lives here so a helper that must run either standalone or inside somebody
// else's transaction can be written once. Domain packages depend on this rather
// than on each other, which is what keeps a shared helper from dragging one
// bounded context into another.
type Querier interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

// Open initializes database clients when databaseURL is set. An empty URL is a
// valid local scaffold mode so /health can run before Postgres is started.
func Open(ctx context.Context, databaseURL string) (*Handles, error) {
	if databaseURL == "" {
		return &Handles{}, nil
	}

	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}

	sqlDB := stdlibOpen(pool)
	orm, err := gorm.Open(postgres.New(postgres.Config{Conn: sqlDB}), &gorm.Config{})
	if err != nil {
		_ = sqlDB.Close()
		pool.Close()
		return nil, err
	}

	return &Handles{Pool: pool, ORM: orm}, nil
}

// Close releases any initialized database resources.
func (h *Handles) Close() {
	if h == nil {
		return
	}
	if h.ORM != nil {
		sqlDB, err := h.ORM.DB()
		if err == nil {
			_ = sqlDB.Close()
		}
	}
	if h.Pool != nil {
		h.Pool.Close()
	}
}

func stdlibOpen(pool *pgxpool.Pool) *sql.DB {
	return stdlib.OpenDBFromPool(pool)
}
