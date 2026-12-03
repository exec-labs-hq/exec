package main

import (
	"context"
	"database/sql"
	"fmt"
	"os"

	"github.com/exec/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

func main() {
	if err := run(context.Background(), os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "migration failed:", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		return fmt.Errorf("DATABASE_URL is required")
	}
	command := "up"
	switch len(args) {
	case 0:
	case 1:
		command = args[0]
	default:
		return fmt.Errorf("pass one migration command")
	}
	allowed := map[string]bool{"up": true, "down": true, "status": true, "version": true}
	if !allowed[command] {
		return fmt.Errorf("unsupported command %q", command)
	}

	db, err := sql.Open("pgx", databaseURL)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.PingContext(ctx); err != nil {
		return err
	}

	provider, err := migrations.NewProvider(ctx, db, false)
	if err != nil {
		return err
	}
	switch command {
	case "up":
		var current, target int64
		current, target, err = provider.GetVersions(ctx)
		if err == nil {
			err = ensureNotNewerSchema(current, target)
		}
		if err == nil {
			_, err = provider.Up(ctx)
		}
	case "down":
		_, err = provider.Down(ctx)
	case "status":
		var statuses []*goose.MigrationStatus
		statuses, err = provider.Status(ctx)
		for _, status := range statuses {
			fmt.Printf("%s %s\n", status.State, status.Source.Path)
		}
	case "version":
		var version int64
		version, err = provider.GetDBVersion(ctx)
		if err == nil {
			fmt.Printf("version %d\n", version)
		}
	}
	return err
}

func ensureNotNewerSchema(current, target int64) error {
	if current > target {
		return fmt.Errorf("database schema version %d is newer than supported version %d", current, target)
	}
	return nil
}
