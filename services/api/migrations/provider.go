package migrations

import (
	"context"
	"database/sql"
	"errors"

	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/pressly/goose/v3/lock"
)

// The old and new version 1 describe different schemas. Separate ledgers
// keep the old version from being mistaken for the current baseline.
const ledger = "public.exec_schema_migrations"

// NewProvider is shared by the migration CLI and optional OSS startup.
func NewProvider(ctx context.Context, db *sql.DB, quiet bool) (*goose.Provider, error) {
	store, err := database.NewStore(database.DialectPostgres, ledger)
	if err != nil {
		return nil, err
	}
	if err := requireCurrentOrEmpty(ctx, db, store); err != nil {
		return nil, err
	}
	locker, err := lock.NewPostgresSessionLocker(lock.WithLockTimeout(1, 5))
	if err != nil {
		return nil, err
	}
	options := []goose.ProviderOption{goose.WithStore(store), goose.WithSessionLocker(locker)}
	if quiet {
		options = append(options, goose.WithLogger(goose.NopLogger()))
	}
	return goose.NewProvider("", db, Files, options...)
}

func requireCurrentOrEmpty(ctx context.Context, db *sql.DB, store database.Store) error {
	var legacy, current, populated bool
	err := db.QueryRowContext(ctx, `SELECT
		to_regclass('public.goose_db_version') IS NOT NULL,
		to_regclass('public.exec_schema_migrations') IS NOT NULL,
		EXISTS (
			SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
				AND c.relname NOT IN ('exec_schema_migrations', 'exec_schema_migrations_id_seq')
		) OR EXISTS (
			SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
			WHERE n.nspname = 'public'
		)
	`).Scan(&legacy, &current, &populated)
	if err != nil {
		return err
	}
	if legacy {
		return errors.New("legacy Exec database detected. Keep or back up that database, then point this release at a fresh database")
	}
	if !populated {
		return nil
	}
	if current {
		baseline, err := store.GetMigration(ctx, db, 1)
		if err != nil && !errors.Is(err, database.ErrVersionNotFound) {
			return err
		}
		if baseline != nil && baseline.IsApplied {
			return nil
		}
	}
	return errors.New("public schema already contains objects without an applied Exec baseline. Use a fresh database")
}
