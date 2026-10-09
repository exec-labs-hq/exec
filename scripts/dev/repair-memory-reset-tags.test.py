"""Bounded reset repair preserves history and fails closed on changed state."""

import importlib.util
from contextlib import contextmanager
from pathlib import Path
import sqlite3
import tempfile
import unittest

spec = importlib.util.spec_from_file_location(
    "repair_memory_reset_tags", Path(__file__).with_name("repair-memory-reset-tags.py")
)
repair = importlib.util.module_from_spec(spec)
spec.loader.exec_module(repair)


@contextmanager
def connect(path):
    conn = sqlite3.connect(path)
    try:
        with conn:
            yield conn
    finally:
        conn.close()


class ResetRepairTest(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="exec-reset-repair-")
        self.database = Path(self.directory.name) / "exec.db"
        self.backup = Path(self.directory.name) / "before.db"
        with connect(self.database) as conn:
            conn.executescript("""
                CREATE TABLE trajectories (
                    id TEXT PRIMARY KEY, judged_at, judged_event_count,
                    judged_fingerprint, judgement_json, scan_points
                );
                CREATE TABLE trajectory_events (
                    id TEXT PRIMARY KEY, trajectory_id, story_role, story_role_source,
                    content_redacted, is_active
                );
                CREATE TABLE memory_candidates (source_trajectory_id);
                CREATE TABLE sync_queue (id TEXT PRIMARY KEY, subject_id, work_kind, status);
                CREATE TABLE curation_checkpoints (job_id);
                CREATE TABLE memory_schema_migrations (version, checksum);
                INSERT INTO memory_schema_migrations VALUES (1, 'immutable');
                INSERT INTO trajectories (id) VALUES ('traj_reset'), ('traj_unrelated');
                INSERT INTO trajectory_events VALUES
                    ('stale', 'traj_reset', 'user_correction', 'code', 'I know how', 1),
                    ('inactive', 'traj_reset', 'error', 'code', 'old revision', 0),
                    ('judge', 'traj_reset', 'retry', 'jev', 'unchanged judge evidence', 1),
                    ('history', 'traj_unrelated', 'user_correction', 'code', 'No', 1);
                INSERT INTO sync_queue VALUES
                    ('complete_job', 'traj_reset', 'curate_trajectory', 'complete');
            """)

    def tearDown(self):
        self.directory.cleanup()

    def rows(self):
        with connect(self.database) as conn:
            return conn.execute("SELECT * FROM trajectory_events ORDER BY id").fetchall()

    def test_dry_run_has_no_writes(self):
        before = self.rows()
        self.assertEqual(
            repair.repair(self.database, ["traj_reset"]),
            {"trajectories": 1, "code_roles": 2, "applied": False},
        )
        self.assertEqual(self.rows(), before)
        self.assertFalse(self.backup.exists())

    def test_scoped_repair_preserves_judge_history_and_backup(self):
        before = self.rows()
        result = repair.repair(self.database, ["traj_reset"], apply=True, backup=self.backup)
        self.assertEqual(result["code_roles"], 2)
        expected = [
            (row[0], row[1], None, None, *row[4:]) if row[1] == "traj_reset" and row[3] == "code" else row
            for row in before
        ]
        self.assertEqual(self.rows(), expected)
        with connect(self.backup) as conn:
            self.assertEqual(conn.execute("SELECT * FROM trajectory_events ORDER BY id").fetchall(), before)
            self.assertEqual(conn.execute("SELECT * FROM memory_schema_migrations").fetchall(), [(1, "immutable")])
        with connect(self.database) as conn:
            self.assertEqual(conn.execute("SELECT * FROM memory_schema_migrations").fetchall(), [(1, "immutable")])
        self.assertEqual(self.backup.stat().st_mode & 0o777, 0o600)
        repeated = repair.repair(self.database, ["traj_reset"], apply=True, backup=self.backup)
        self.assertEqual(repeated["code_roles"], 0)

    def test_changed_reset_preconditions_do_not_write_or_create_backup(self):
        changes = [
            "UPDATE trajectories SET judged_at = 1 WHERE id = 'traj_reset'",
            "INSERT INTO memory_candidates VALUES ('traj_reset')",
            "INSERT INTO sync_queue VALUES ('active', 'traj_reset', 'curate_trajectory', 'running')",
            "INSERT INTO curation_checkpoints VALUES ('complete_job')",
        ]
        for change in changes:
            with self.subTest(change=change):
                with connect(self.database) as conn:
                    conn.execute("BEGIN")
                    conn.execute(change)
                    # Use a separate snapshot so each case starts from the same reset state.
                    case_db = Path(self.directory.name) / "case.db"
                    case_db.unlink(missing_ok=True)
                    case = sqlite3.connect(case_db)
                    case.executescript("\n".join(conn.iterdump()))
                    case.close()
                    conn.rollback()
                with self.assertRaises(repair.UnsafeRepair):
                    repair.repair(case_db, ["traj_reset"], apply=True, backup=self.backup)
                self.assertFalse(self.backup.exists())
                with connect(case_db) as conn:
                    self.assertEqual(conn.execute("SELECT COUNT(*) FROM trajectory_events WHERE story_role_source='code'").fetchone()[0], 3)

    def test_scope_missing_backup_and_overwrite_fail_closed(self):
        for ids in [[], ["traj_reset"] * 2, [f"traj_{i}" for i in range(6)], ["traj_%"], ["traj_missing"]]:
            with self.subTest(ids=ids), self.assertRaises(repair.UnsafeRepair):
                repair.repair(self.database, ids)
        with self.assertRaises(repair.UnsafeRepair):
            repair.repair(self.database, ["traj_reset"], apply=True)
        self.backup.write_text("existing backup")
        before = self.rows()
        with self.assertRaises(FileExistsError):
            repair.repair(self.database, ["traj_reset"], apply=True, backup=self.backup)
        self.assertEqual(self.rows(), before)
        self.assertEqual(self.backup.read_text(), "existing backup")


if __name__ == "__main__":
    unittest.main()
