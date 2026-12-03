package main

import (
	"context"
	"database/sql"
	"os"
	"strings"
	"testing"

	_ "github.com/jackc/pgx/v5/stdlib"
)

func TestEnsureNotNewerSchemaRejectsFutureVersion(t *testing.T) {
	if err := ensureNotNewerSchema(0, 1); err != nil {
		t.Fatalf("empty db refused: %v", err)
	}
	if err := ensureNotNewerSchema(1, 1); err != nil {
		t.Fatalf("current db refused: %v", err)
	}
	if err := ensureNotNewerSchema(1, 2); err != nil {
		t.Fatalf("upgrade db refused: %v", err)
	}
	err := ensureNotNewerSchema(2, 1)
	if err == nil || !strings.Contains(err.Error(), "newer than supported") {
		t.Fatalf("expected newer schema error, got %v", err)
	}
}

func TestRunUpRefusesNewerDatabaseSchema(t *testing.T) {
	url := os.Getenv("EXEC_TEST_MIGRATION_DATABASE_URL")
	if url == "" {
		t.Skip("EXEC_TEST_MIGRATION_DATABASE_URL is not set")
	}
	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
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
	t.Setenv("DATABASE_URL", url)
	if err := run(context.Background(), []string{"up"}); err != nil {
		t.Fatalf("initial migrate up: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO exec_schema_migrations(version_id, is_applied) VALUES (2, true)`); err != nil {
		t.Fatal(err)
	}
	err = run(context.Background(), []string{"up"})
	if err == nil || !strings.Contains(err.Error(), "newer than supported") {
		t.Fatalf("expected migrate up to refuse v2 schema, got %v", err)
	}
}
