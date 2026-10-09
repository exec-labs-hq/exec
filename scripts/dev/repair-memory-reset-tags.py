#!/usr/bin/env python3
"""One-off dev repair for explicitly selected, already-reset trajectories.

Default is a dry run. --apply requires a new backup path and fails closed if
any selected trajectory has been judged again, has a candidate or active job,
or has a curation checkpoint. The current Rust pretagger recomputes code roles
on the next scan; judge-generated roles and historical trajectories are kept.
"""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3


class UnsafeRepair(ValueError):
    pass


def validate_scope(trajectory_ids):
    ids = tuple(trajectory_ids)
    if not 1 <= len(ids) <= 5 or len(set(ids)) != len(ids):
        raise UnsafeRepair("Select between one and five distinct trajectory IDs")
    if any(not re.fullmatch(r"traj_[a-zA-Z0-9_-]{1,128}", value) for value in ids):
        raise UnsafeRepair("Use exact trajectory IDs, without patterns")
    return ids


def inspect_reset(conn, ids):
    slots = ",".join("?" for _ in ids)
    rows = conn.execute(
        f"SELECT id, judged_at, judged_event_count, judged_fingerprint, "
        f"judgement_json, scan_points FROM trajectories WHERE id IN ({slots})", ids
    ).fetchall()
    if len(rows) != len(ids) or any(any(value is not None for value in row[1:]) for row in rows):
        raise UnsafeRepair("Every selected trajectory must exist and remain fully reset")
    checks = [
        (f"SELECT COUNT(*) FROM memory_candidates WHERE source_trajectory_id IN ({slots})", "candidate"),
        (f"SELECT COUNT(*) FROM sync_queue WHERE subject_id IN ({slots}) "
         "AND work_kind = 'curate_trajectory' AND status NOT IN ('complete', 'failed', 'cancelled')", "active curation job"),
        (f"SELECT COUNT(*) FROM curation_checkpoints c JOIN sync_queue q ON c.job_id = q.id "
         f"WHERE q.subject_id IN ({slots})", "curation checkpoint"),
    ]
    for query, reason in checks:
        if conn.execute(query, ids).fetchone()[0]:
            raise UnsafeRepair(f"Selected trajectories have a {reason}")
    return conn.execute(
        f"SELECT COUNT(*) FROM trajectory_events WHERE trajectory_id IN ({slots}) "
        "AND story_role_source = 'code'", ids
    ).fetchone()[0]


def snapshot_database(database, backup):
    backup = Path(backup).absolute()
    # Refuse overwrite and keep private conversation data accessible only to its owner.
    descriptor = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(descriptor)
    try:
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as source:
            with closing(sqlite3.connect(backup)) as destination:
                source.backup(destination)
    except BaseException:
        backup.unlink(missing_ok=True)
        raise
    return str(backup)


def repair(database, trajectory_ids, *, apply=False, backup=None):
    ids = validate_scope(trajectory_ids)
    database = Path(database).absolute()
    if apply and backup is None:
        raise UnsafeRepair("Applying a repair requires a new backup path")
    mode = "rw" if apply else "ro"
    conn = sqlite3.connect(database.as_uri() + f"?mode={mode}", uri=True, timeout=5)
    try:
        if not apply:
            conn.execute("PRAGMA query_only = 1")
        conn.execute("BEGIN IMMEDIATE" if apply else "BEGIN")
        count = inspect_reset(conn, ids)
        result = {"trajectories": len(ids), "code_roles": count, "applied": apply}
        if apply and count:
            # The reserved write lock prevents new jobs/candidates between the
            # preflight, consistent backup snapshot, and narrowly scoped update.
            result["backup"] = snapshot_database(database, backup)
            slots = ",".join("?" for _ in ids)
            changed = conn.execute(
                f"UPDATE trajectory_events SET story_role = NULL, story_role_source = NULL "
                f"WHERE trajectory_id IN ({slots}) AND story_role_source = 'code'", ids
            ).rowcount
            if changed != count or inspect_reset(conn, ids) != 0:
                raise UnsafeRepair("Repair verification failed")
        conn.commit()
        return result
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--trajectory", action="append", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup", type=Path)
    args = parser.parse_args()
    try:
        result = repair(args.database, args.trajectory, apply=args.apply, backup=args.backup)
    except (UnsafeRepair, OSError, sqlite3.Error) as error:
        parser.exit(1, f"Repair stopped: {error}\n")
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
