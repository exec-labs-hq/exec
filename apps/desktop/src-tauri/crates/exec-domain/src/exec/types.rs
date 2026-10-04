//! Shared constants for Exec-owned Goal and Run files.

pub const MAX_LOGICAL_PATH_BYTES: usize = 512;
pub(crate) const GOALS_DIR: &str = "goals";
pub const MAX_EXEC_GITIGNORE_BYTES: u64 = 64 * 1024;
pub const EXEC_CONFIG: &str = "{\n  \"schemaVersion\": 2\n}\n";
pub const EXEC_README: &str = "# Exec workspace\n\nGoal and Run artifacts live under `goals/`.\nPlan-mode plans live in `plans/<KEY>-<slug>/` and are committed with the repository.\nLocal worker control data lives under `runs/` and is ignored by Git.\n";
pub const MANAGED_BLOCK_START: &str = "<!-- BEGIN EXEC (managed) -->";
pub const MANAGED_BLOCK_END: &str = "<!-- END EXEC (managed) -->";
pub const MANAGED_BLOCK: &str = "<!-- BEGIN EXEC (managed) -->\n## Exec workspace\n\nExec stores durable Goal and Run artifacts under `.exec/goals/`.\nPlan-mode Markdown belongs only in `.exec/plans/<KEY>-<slug>/`: the agent owns `plan.md` and the optional PRDs and decisions, while Exec owns identity, lifecycle files, and `request.md`.\nWorker control data under `.exec/runs/` is managed locally.\n<!-- END EXEC (managed) -->";
