package main

import (
	"context"
	"database/sql"
	"flag"
	"io"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/exec/api/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

const (
	ossAutoMigrateEnv = "EXEC_OSS_AUTO_MIGRATE"
	ossMigrateTimeout = 30 * time.Second
)

func shouldAutoMigrate(args []string, getenv func(string) string) (bool, error) {
	fs := flag.NewFlagSet("exec-api", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	flagVal := fs.Bool("oss-migrate", false, "apply embedded Postgres migrations before serving")
	if err := fs.Parse(args); err != nil {
		return false, err
	}
	flagVisited := false
	fs.Visit(func(f *flag.Flag) {
		if f.Name == "oss-migrate" {
			flagVisited = true
		}
	})
	if flagVisited {
		return *flagVal, nil
	}
	switch strings.ToLower(strings.TrimSpace(getenv(ossAutoMigrateEnv))) {
	case "1", "true":
		return true, nil
	default:
		return false, nil
	}
}

func runOSSMigrations(ctx context.Context, sqlDB *sql.DB) error {
	migCtx, cancel := context.WithTimeout(ctx, ossMigrateTimeout)
	defer cancel()
	goose.SetLogger(goose.NopLogger())
	goose.SetBaseFS(migrations.Files)
	if err := goose.SetDialect("postgres"); err != nil {
		return err
	}
	return goose.UpContext(migCtx, sqlDB, ".")
}

func mustRunOSSMigrations(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) {
	if pool == nil {
		return
	}
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer func() { _ = sqlDB.Close() }()
	if err := runOSSMigrations(ctx, sqlDB); err != nil {
		logger.Error("oss database migration failed", "error", err)
		os.Exit(1)
	}
	logger.Info("oss database migrations ready")
}
