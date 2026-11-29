//! Durable placement for sandboxed Swarm attempts.
pub(in crate::store) const SQL: &str = r#"
ALTER TABLE orchestration_worker_attempts ADD COLUMN sandbox_workspace_path TEXT;
"#;
