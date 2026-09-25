//! Shared constants for Exec-owned Goal and Run files.

pub const MAX_LOGICAL_PATH_BYTES: usize = 512;
pub(crate) const GOALS_DIR: &str = "goals";
pub const MAX_EXEC_GITIGNORE_BYTES: u64 = 64 * 1024;
pub const EXEC_CONFIG: &str = "{\n  \"schemaVersion\": 2\n}\n";
pub const EXEC_README: &str = "# Exec workspace\n\nGoal and Run artifacts live under `goals/`.\nA Plan-mode Run may hold agent-authored Markdown in `goals/<goal>/runs/<run>/planning/`.\nLocal worker control data lives under `runs/` and is ignored by Git.\n";
pub const MANAGED_BLOCK_START: &str = "<!-- BEGIN EXEC (managed) -->";
pub const MANAGED_BLOCK_END: &str = "<!-- END EXEC (managed) -->";
pub const MANAGED_BLOCK: &str = "<!-- BEGIN EXEC (managed) -->\n## Exec workspace\n\nExec stores durable Goal and Run artifacts under `.exec/goals/`.\nPlan-mode Markdown belongs only in `.exec/goals/<goal>/runs/<run>/planning/`: the agent owns `plan.md` and optional PRDs, while Exec owns identity and lifecycle files.\nWorker control data under `.exec/runs/` is managed locally.\n<!-- END EXEC (managed) -->";
