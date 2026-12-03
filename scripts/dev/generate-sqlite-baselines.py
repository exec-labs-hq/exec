#!/usr/bin/env python3
"""Generate the SQLite version-1 baselines from disposable database files."""

import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
TAURI = ROOT / "apps/desktop/src-tauri"
DOMAIN = TAURI / "crates/exec-domain"
MEMORY = TAURI / "crates/exec-memoryd"
BROWSER = TAURI / "src/browser/profile"
DOMAIN_SQL = DOMAIN / "src/store/migrations/schema"
BROWSER_TEST = "browser::profile::store::migration_tests::create_browser_baseline_sources"


def run(*argv, env=None):
    subprocess.run(argv, cwd=ROOT, env=env, check=True)


def create_source(crate, example, database, *arguments):
    run(
        "cargo", "run", "--locked", "--manifest-path", TAURI / "Cargo.toml",
        "-p", crate, "--example", example, "--", database, *arguments,
    )


def collect(scratch):
    domain_db = scratch / "domain.sqlite"
    memory_db = scratch / "memory.sqlite"
    create_source("exec-domain", "open_local_store", domain_db)
    create_source("exec-memoryd", "create_baseline_source", memory_db, "--projection")
    run(
        "bash", ROOT / "scripts/agents/agent-verify", "--keep-rust-cache",
        "--cargo", "test", "--locked", "--manifest-path", TAURI / "Cargo.toml",
        "-p", "app-native", "--bin", "app-native",
        BROWSER_TEST, "--", "--ignored", "--exact",
        env={**os.environ, "EXEC_BROWSER_BASELINE_SOURCE_DIR": str(scratch)},
    )

    domain_output = scratch / "domain"
    domain_output.mkdir()
    run(sys.executable, DOMAIN / "scripts/generate_schema.py",
        "--source", domain_db, "--output", domain_output)
    yield from ((source, DOMAIN_SQL / source.name) for source in sorted(domain_output.glob("*.sql")))

    memory_outputs = (
        ("core", MEMORY / "migrations/0001_production_baseline.sql"),
        ("note-search", MEMORY / "src/search/note_search.sql"),
        ("trajectory-search", MEMORY / "src/db/trajectory_search/schema.sql"),
    )
    for section, destination in memory_outputs:
        output = scratch / (section + ".sql")
        run(sys.executable, MEMORY / "scripts/generate-baseline.py",
            memory_db, output, "--section", section)
        yield output, destination

    browser_output = scratch / "browser"
    browser_output.mkdir()
    run(sys.executable, ROOT / "scripts/dev/export-browser-baselines.py",
        "--source-dir", scratch, "--output-dir", browser_output)
    yield from ((source, BROWSER / source.name) for source in sorted(browser_output.glob("*.sql")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="compare generated SQL with the repository")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="exec-sqlite-baselines-") as directory:
        artifacts = list(collect(Path(directory)))
        differences = [
            (source, destination)
            for source, destination in artifacts
            if not destination.exists() or source.read_bytes() != destination.read_bytes()
        ]
        if args.check and differences:
            paths = "\n".join(str(destination.relative_to(ROOT)) for _, destination in differences)
            raise SystemExit("Generated schema differs from the committed files:\n" + paths)
        for source, destination in differences:
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(source.read_bytes())
        print(f"Verified {len(artifacts)} generated SQLite schema files.")


if __name__ == "__main__":
    main()
