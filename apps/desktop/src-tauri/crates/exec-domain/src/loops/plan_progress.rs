//! How far a Loop's plan is, read from its own `plan.md`.
//!
//! A Loop Run that was given a plan may not call its goal achieved while the
//! plan says the work is not done. This reads the plan and nothing else: the
//! folder is chosen by Exec from its own record, never by the agent.

use std::path::Path;

use crate::exec::plan::scan::read_plan_file;
use crate::exec::plan::{parse_checklist, parse_folder_name, parse_plan_header, PlanStatus};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlanProgress {
    pub status: PlanStatus,
    pub done: usize,
    pub total: usize,
}

impl PlanProgress {
    pub fn is_done(&self) -> bool {
        self.status == PlanStatus::Done && self.done == self.total
    }

    pub fn open_items(&self) -> usize {
        self.total.saturating_sub(self.done)
    }
}

/// The progress of the plan folder at `directory`, or `None` when it cannot be
/// read as a valid plan. Callers must preserve this uncertainty and may not
/// treat it as evidence that the goal has been achieved.
pub fn read_progress(directory: &Path) -> Option<PlanProgress> {
    let folder = directory.file_name()?.to_str()?;
    let text = read_plan_file(directory, "plan.md").ok()?;
    let header = parse_plan_header(&text, parse_folder_name(folder).ok()?).ok()?;
    let (done, total) = match parse_checklist(&text) {
        Ok(Some(checklist)) => (checklist.done_count(), checklist.total()),
        Ok(None) => (0, 0),
        Err(_) => return None,
    };
    Some(PlanProgress {
        status: header.status,
        done,
        total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(status: &str, checklist: &[(&str, bool)]) -> String {
        let mut text = format!(
            "---\nexec: plan/v1\nid: EXE-7\nkind: feature\nstatus: {status}\ntitle: Port config\n\
             summary: Move it.\nupdated: 2026-10-02T14:02:00Z\n---\n\n> Approved by human.\n\n"
        );
        text.push_str("## Checklist\n\n<!-- exec-checklist:v1 agent-managed -->\n");
        for (index, (item, done)) in checklist.iter().enumerate() {
            let mark = if *done { "x" } else { " " };
            text.push_str(&format!("- [{mark}] C{} {item}\n", index + 1));
        }
        text
    }

    fn folder(text: &str) -> (tempfile::TempDir, std::path::PathBuf) {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("EXE-7-port-config");
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(directory.join("plan.md"), text).unwrap();
        (root, directory)
    }

    #[test]
    fn a_building_plan_counts_its_open_items() {
        let (_root, directory) = folder(&plan(
            "building",
            &[("one", true), ("two", false), ("three", false)],
        ));
        let progress = read_progress(&directory).unwrap();
        assert_eq!(
            (progress.status, progress.done, progress.total),
            (PlanStatus::Building, 1, 3)
        );
        assert!(!progress.is_done());
        assert_eq!(progress.open_items(), 2);
    }

    #[test]
    fn a_done_plan_is_done() {
        let (_root, directory) = folder(&plan("done", &[("one", true)]));
        assert!(read_progress(&directory).unwrap().is_done());
    }

    #[test]
    fn a_missing_or_unparseable_plan_is_unknown_not_open() {
        let root = tempfile::tempdir().unwrap();
        assert_eq!(read_progress(&root.path().join("EXE-7-port-config")), None);
        let (_root, directory) = folder("not a plan");
        assert_eq!(read_progress(&directory), None);
    }
}

#[cfg(test)]
#[path = "plan_progress_completion_tests.rs"]
mod completion_tests;
