//! A chat opts in to Swarm. Every existing chat starts with it off.

pub(in crate::store) const SQL: &str = r#"
ALTER TABLE conversations ADD COLUMN swarm_enabled INTEGER NOT NULL DEFAULT 0
  CHECK(swarm_enabled IN (0, 1));
"#;
