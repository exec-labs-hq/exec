package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"github.com/jackc/pgx/v5"
)

// Save a private, versioned snapshot before the first pending migration. Regular
// shutdown backups never replace this file.
func backupOSSBeforeUpgrade(ctx context.Context, conn *pgx.ConnConfig, version int64) error {
	if !filepath.IsAbs(conn.Host) || conn.User != "exec" || conn.Database != "exec" {
		return errors.New("pre-migration backup requires the private Exec database")
	}
	executable, err := os.Executable()
	if err != nil {
		return errors.New("could not locate the bundled database backup tool")
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return errors.New("could not resolve the bundled database backup tool")
	}
	pgDir := filepath.Join(filepath.Dir(os.Getenv(ossEndpointFileEnv)), "postgres")
	if err := os.MkdirAll(pgDir, 0700); err != nil {
		return errors.New("could not create the pre-migration backup directory")
	}
	dir := filepath.Join(pgDir, "pre-migration")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return errors.New("could not create the pre-migration backup directory")
	}
	for _, checked := range []string{pgDir, dir} {
		info, err := os.Lstat(checked)
		if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
			return errors.New("pre-migration backup directory is not private")
		}
	}
	staged, err := os.CreateTemp(dir, ".oss-pre-migration-*.sql")
	if err != nil {
		return errors.New("could not stage the pre-migration backup")
	}
	defer func() { _ = os.Remove(staged.Name()) }()
	defer func() { _ = staged.Close() }()
	pgDump := filepath.Join(filepath.Dir(executable), "../postgres/bin/pg_dump")
	cmd := exec.CommandContext(ctx, pgDump, "--no-password", "--no-owner", "--no-privileges",
		"--host", conn.Host, "--port", fmt.Sprint(conn.Port), "--username", conn.User, conn.Database)
	cmd.Env = []string{"PGPASSWORD=" + conn.Password, "LC_ALL=C", "TZ=UTC"}
	cmd.Stdout = staged
	if err := cmd.Run(); err != nil {
		return errors.New("pre-migration postgres backup failed")
	}
	if err := staged.Sync(); err != nil {
		return errors.New("could not sync the pre-migration backup")
	}
	if err := staged.Close(); err != nil {
		return errors.New("could not close the pre-migration backup")
	}
	name := filepath.Join(dir, fmt.Sprintf("oss-pre-migration-v%d.sql", version))
	if err := os.Rename(staged.Name(), name); err != nil {
		return errors.New("could not publish the pre-migration backup")
	}
	directory, err := os.Open(dir)
	if err != nil {
		return errors.New("could not open the pre-migration backup directory")
	}
	defer func() { _ = directory.Close() }()
	if err := directory.Sync(); err != nil {
		return errors.New("could not sync the pre-migration backup directory")
	}
	return nil
}
