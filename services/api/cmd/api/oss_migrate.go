package main

import (
	"context"
	"database/sql"
	"errors"
	"flag"
	"io"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/exec/api/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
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

func runOSSMigrations(ctx context.Context, sqlDB *sql.DB, beforeUpgrade func(context.Context, int64) error) error {
	migCtx, cancel := context.WithTimeout(ctx, ossMigrateTimeout)
	defer cancel()
	provider, err := migrations.NewProvider(migCtx, sqlDB, true)
	if err != nil {
		return err
	}
	current, target, err := provider.GetVersions(migCtx)
	if err != nil {
		return err
	}
	if err := prepareOSSMigration(migCtx, current, target, beforeUpgrade); err != nil {
		return err
	}
	_, err = provider.Up(migCtx)
	return err
}

func prepareOSSMigration(ctx context.Context, current, target int64, beforeUpgrade func(context.Context, int64) error) error {
	if current > target {
		return errors.New("database schema requires a newer version of Exec")
	}
	if current > 0 && current < target && beforeUpgrade != nil {
		return beforeUpgrade(ctx, current)
	}
	return nil
}

func mustRunOSSMigrations(ctx context.Context, pool *pgxpool.Pool, logger *slog.Logger) {
	if pool == nil {
		return
	}
	sqlDB := stdlib.OpenDBFromPool(pool)
	defer func() { _ = sqlDB.Close() }()
	var beforeUpgrade func(context.Context, int64) error
	if os.Getenv(ossSupervisorEpochEnv) != "" && os.Getenv(ossEndpointFileEnv) != "" {
		beforeUpgrade = func(ctx context.Context, version int64) error {
			return backupOSSBeforeUpgrade(ctx, pool.Config().ConnConfig, version)
		}
	}
	if err := runOSSMigrations(ctx, sqlDB, beforeUpgrade); err != nil {
		logger.Error("oss database migration failed", "error", err)
		os.Exit(1)
	}
	logger.Info("oss database migrations ready")
}
