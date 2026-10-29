//! Reports: the whole of a long result, kept apart from the message that announces it.
//!
//! A report belongs to a Run and goes with it. It is not a child of the message that points at
//! it, because messages are pruned while the Run is still going and a dependent may read the
//! report long after. What is listed and budgeted lives in `orchestration_reports`; the text lives
//! in `orchestration_report_bodies`, so counting and listing never read a body.

pub(in crate::store) const SQL: &str = r#"
CREATE TABLE orchestration_reports(
  id               TEXT PRIMARY KEY CHECK(length(id) BETWEEN 8 AND 64),
  run_id           TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  author_worker_id TEXT REFERENCES orchestration_workers(id) ON DELETE SET NULL,
  author_path      TEXT NOT NULL CHECK(length(author_path) BETWEEN 1 AND 512),
  chars            INTEGER NOT NULL CHECK(chars BETWEEN 1 AND 60000),
  bytes            INTEGER NOT NULL CHECK(bytes >= chars),
  sha256           TEXT NOT NULL CHECK(length(sha256) = 64),
  created_at_ms    INTEGER NOT NULL
);
CREATE INDEX orchestration_reports_by_run ON orchestration_reports(run_id, created_at_ms);
CREATE TABLE orchestration_report_bodies(
  report_id TEXT PRIMARY KEY REFERENCES orchestration_reports(id) ON DELETE CASCADE,
  body      TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 60000)
);
ALTER TABLE orchestration_messages ADD COLUMN report_id TEXT
  CHECK(report_id IS NULL OR length(report_id) BETWEEN 8 AND 64);
"#;
