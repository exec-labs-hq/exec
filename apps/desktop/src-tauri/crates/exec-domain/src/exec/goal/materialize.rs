//! Idempotent creation of the durable disk record for one admitted Goal Run.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use crate::goal::{GoalSlug, RunPhase};

use super::brief::{read_brief, read_brief_in_dir, write_brief, GoalBrief};
use super::identity::{write_goal_identity, write_run_identity};
use super::layout::run_dir;
use super::run_dir::{scaffold_run, write_state, RunState};

/// SQLite-resolved data that is safe to materialize beneath one owned worktree.
///
/// The task list is intentionally derived only from `objective`: the current
/// model retains no more granular durable task source at Run admission time.
#[derive(Debug, Clone)]
pub(crate) struct RunArtifactSeed {
    pub slug: GoalSlug,
    pub goal_key: String,
    pub run_id: String,
    pub attempt_no: i64,
    pub title: String,
    pub objective: String,
    pub phase: RunPhase,
    pub task_workers: BTreeMap<String, String>,
}

/// Create a Run's required files without rewriting a prior Run record.
///
/// `scaffold_run` verifies byte equality for immutable files, so retries are
/// idempotent while conflicting data is refused rather than silently replaced.
pub(crate) fn materialize_run(root: &Path, seed: &RunArtifactSeed) -> io::Result<()> {
    write_goal_identity(root, seed.slug.as_str(), &seed.goal_key)?;
    ensure_root_brief(root, seed)?;
    let brief = existing_run_brief(root, seed)?;
    let tasks = if seed.objective.trim().is_empty() {
        Vec::new()
    } else {
        vec![seed.objective.clone()]
    };
    let state = RunState {
        phase: phase_name(seed.phase).to_string(),
        task_workers: seed.task_workers.clone(),
    };

    scaffold_run(
        root,
        seed.slug.as_str(),
        &seed.run_id,
        &brief,
        &tasks,
        &state,
    )?;
    write_run_identity(root, seed.slug.as_str(), &seed.run_id, seed.attempt_no)?;
    write_state(root, seed.slug.as_str(), &seed.run_id, &state)?;
    Ok(())
}

/// Establish the Goal definition before any Run state is written.
///
/// A root brief is the durable identity of a Goal. It is created once, then
/// preserved when its objective still matches SQLite. A different objective is
/// a conflict, not an opportunity to rewrite durable work.
fn ensure_root_brief(root: &Path, seed: &RunArtifactSeed) -> io::Result<()> {
    let expected = GoalBrief {
        title: seed.title.clone(),
        objective: seed.objective.clone(),
    };
    match read_brief(root, seed.slug.as_str()) {
        Ok(existing) if existing.objective == expected.objective => Ok(()),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Goal brief differs from its durable objective",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            write_brief(root, seed.slug.as_str(), &expected)
        }
        Err(error) => Err(error),
    }
}

fn existing_run_brief(root: &Path, seed: &RunArtifactSeed) -> io::Result<GoalBrief> {
    let initial = || GoalBrief {
        title: seed.title.clone(),
        objective: seed.objective.clone(),
    };
    let directory = match run_dir(root, seed.slug.as_str(), &seed.run_id, false) {
        Ok(directory) => directory,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(initial()),
        Err(error) => return Err(error),
    };
    match read_brief_in_dir(&directory) {
        Ok(brief) if brief.objective == seed.objective => Ok(brief),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Run brief differs from its durable objective",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(initial()),
        Err(error) => Err(error),
    }
}

fn phase_name(phase: RunPhase) -> &'static str {
    match phase {
        RunPhase::Planning => "planning",
        RunPhase::Preparing => "preparing",
        RunPhase::Running => "running",
        RunPhase::NeedsHuman => "needs_human",
        RunPhase::Review => "review",
        RunPhase::Settled => "settled",
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use crate::goal::{GoalSlug, RunPhase};

    use super::{materialize_run, RunArtifactSeed};

    fn root() -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("exec-goal-materialize-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn seed() -> RunArtifactSeed {
        RunArtifactSeed {
            slug: GoalSlug::parse("durable-goal").unwrap(),
            goal_key: "EXE-1".to_string(),
            run_id: "run-1".to_string(),
            attempt_no: 1,
            title: "Durable Goal".to_string(),
            objective: "Use the durable objective as the one task.".to_string(),
            phase: RunPhase::Running,
            task_workers: [("worker-1".to_string(), "starting".to_string())]
                .into_iter()
                .collect(),
        }
    }

    #[test]
    fn materialization_is_idempotent_and_uses_only_the_goal_objective_as_a_task() {
        let root = root();
        let seed = seed();

        materialize_run(&root, &seed).unwrap();
        let run = root.join(".exec/goals/durable-goal/runs/run-1");
        let first_tasks = fs::read_to_string(run.join("tasks.md")).unwrap();
        materialize_run(&root, &seed).unwrap();

        assert_eq!(
            first_tasks,
            "# Tasks\n\n1. Use the durable objective as the one task.\n"
        );
        assert_eq!(
            fs::read_to_string(run.join("brief.md")).unwrap(),
            "<!-- exec-goal-brief:v1 -->\n# Durable Goal\n\n## Objective\n\nUse the durable objective as the one task.\n"
        );
        assert_eq!(
            fs::read_to_string(root.join(".exec/goals/durable-goal/brief.md")).unwrap(),
            "<!-- exec-goal-brief:v1 -->\n# Durable Goal\n\n## Objective\n\nUse the durable objective as the one task.\n"
        );
        assert_eq!(
            fs::read_to_string(run.join("state.json")).unwrap(),
            "{\n  \"phase\": \"running\",\n  \"taskWorkers\": {\n    \"worker-1\": \"starting\"\n  }\n}"
        );
        assert!(run.join("journal").is_dir());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn conflicting_retry_never_rewrites_immutable_run_files() {
        let root = root();
        let seed = seed();
        materialize_run(&root, &seed).unwrap();
        let mut changed = seed.clone();
        changed.objective = "A different objective must not overwrite the Run.".to_string();

        assert!(materialize_run(&root, &changed).is_err());
        assert!(
            fs::read_to_string(root.join(".exec/goals/durable-goal/runs/run-1/tasks.md"))
                .unwrap()
                .contains("Use the durable objective as the one task.")
        );
        assert!(
            fs::read_to_string(root.join(".exec/goals/durable-goal/brief.md"))
                .unwrap()
                .contains("Use the durable objective as the one task.")
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_goal_rename_keeps_the_existing_run_brief() {
        let root = root();
        let seed = seed();
        materialize_run(&root, &seed).unwrap();
        let mut renamed = seed.clone();
        renamed.title = "Renamed Goal".to_string();

        materialize_run(&root, &renamed).unwrap();

        assert!(
            fs::read_to_string(root.join(".exec/goals/durable-goal/runs/run-1/brief.md"))
                .unwrap()
                .contains("# Durable Goal")
        );
        assert!(
            fs::read_to_string(root.join(".exec/goals/durable-goal/brief.md"))
                .unwrap()
                .contains("# Durable Goal")
        );
        let _ = fs::remove_dir_all(root);
    }
}
