package migrations_test

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"os"
	"strings"
	"testing"

	"github.com/exec/api/migrations"
	"github.com/jackc/pgx/v5/pgconn"
	_ "github.com/jackc/pgx/v5/stdlib"
)

func migrationDB(t *testing.T) *sql.DB {
	t.Helper()
	url := os.Getenv("EXEC_TEST_MIGRATION_DATABASE_URL")
	if url == "" {
		if os.Getenv("CI") != "" {
			t.Fatal("EXEC_TEST_MIGRATION_DATABASE_URL is required in CI")
		}
		t.Skip("EXEC_TEST_MIGRATION_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Ping(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	// Reset only the explicitly supplied disposable migration database.
	if _, err := db.Exec(`DO $$
		DECLARE name text;
		BEGIN
			FOR name IN SELECT nspname FROM pg_namespace
				WHERE nspname NOT LIKE 'pg\_%' AND nspname <> 'information_schema' LOOP
				EXECUTE format('DROP SCHEMA %I CASCADE', name);
			END LOOP;
			CREATE SCHEMA public;
		END $$`); err != nil {
		t.Fatal(err)
	}
	return db
}

func migrate(t *testing.T, db *sql.DB) {
	t.Helper()
	ctx := context.Background()
	provider, err := migrations.NewProvider(ctx, db, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatal(err)
	}
}

func exec(t *testing.T, db *sql.DB, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(query, args...); err != nil {
		t.Fatalf("%s: %v", query, err)
	}
}

func assertSQLState(t *testing.T, err error, want string) {
	t.Helper()
	var databaseError *pgconn.PgError
	if !errors.As(err, &databaseError) || databaseError.Code != want {
		t.Fatalf("expected PostgreSQL SQLSTATE %s, got %v", want, err)
	}
}

func TestBaselineAppliesOnceAndRefusesDestructiveRollback(t *testing.T) {
	files, err := fs.Glob(migrations.Files, "*.sql")
	if err != nil || len(files) != 1 || files[0] != "000001_baseline.sql" {
		t.Fatalf("expected only the version 1 baseline, got %v: %v", files, err)
	}
	db := migrationDB(t)
	ctx := context.Background()
	provider, err := migrations.NewProvider(ctx, db, true)
	if err != nil {
		t.Fatal(err)
	}
	result, err := provider.Up(ctx)
	if err != nil || len(result) != 1 || result[0].Source.Version != 1 {
		t.Fatalf("initial baseline: %v %v", result, err)
	}
	exec(t, db, `INSERT INTO users(id) VALUES('user_baseline')`)
	result, err = provider.Up(ctx)
	if err != nil || len(result) != 0 {
		t.Fatalf("second apply must leave the database alone: %v %v", result, err)
	}
	_, err = provider.Down(ctx)
	assertSQLState(t, err, "P0001")
	var users int
	if err := db.QueryRow(`SELECT count(*) FROM users WHERE id='user_baseline'`).Scan(&users); err != nil || users != 1 {
		t.Fatalf("rollback must preserve the existing row: %d %v", users, err)
	}
	version, err := provider.GetDBVersion(ctx)
	if err != nil || version != 1 {
		t.Fatalf("active version = %d, want 1: %v", version, err)
	}
}

func TestBaselineRejectsPopulatedDatabaseWithoutItsLedger(t *testing.T) {
	for _, test := range []struct {
		name, schema, message string
	}{
		{"legacy version 1", `CREATE TABLE goose_db_version(version_id bigint);
			INSERT INTO goose_db_version VALUES(1)`, "legacy Exec database"},
		{"legacy version 38", `CREATE TABLE goose_db_version(version_id bigint);
			INSERT INTO goose_db_version VALUES(38)`, "legacy Exec database"},
		{"unversioned", "", "without an applied Exec baseline"},
	} {
		t.Run(test.name, func(t *testing.T) {
			db := migrationDB(t)
			exec(t, db, `CREATE TABLE users(id text); INSERT INTO users VALUES('user_keep')`)
			if test.schema != "" {
				exec(t, db, test.schema)
			}
			if _, err := migrations.NewProvider(context.Background(), db, true); err == nil || !strings.Contains(err.Error(), test.message) {
				t.Fatalf("expected refusal to migrate this database, got %v", err)
			}
			var unchanged bool
			if err := db.QueryRow(`SELECT EXISTS(SELECT 1 FROM users WHERE id='user_keep')
				AND to_regclass('public.exec_schema_migrations') IS NULL`).Scan(&unchanged); err != nil || !unchanged {
				t.Fatalf("refusal changed data or migration metadata: %t %v", unchanged, err)
			}
		})
	}
}

func TestBaselineExcludesRetiredStorage(t *testing.T) {
	db := migrationDB(t)
	migrate(t, db)
	var leftover int
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM information_schema.tables
		 WHERE table_schema='public' AND table_name IN ('organizations','cloud_repositories','goals','loops','loop_run_summaries'))
		+ (SELECT count(*) FROM information_schema.columns WHERE table_schema='public'
		   AND column_name IN ('organization_id','ownership_epoch','max_active_workers',
		                       'max_active_mutation_workers','bootstrap_challenge_sha256','processed_at'))
		+ (SELECT count(*) FROM information_schema.schemata WHERE schema_name='retired_plans')`).Scan(&leftover); err != nil || leftover != 0 {
		t.Fatalf("baseline includes %d retired schema objects: %v", leftover, err)
	}
}
