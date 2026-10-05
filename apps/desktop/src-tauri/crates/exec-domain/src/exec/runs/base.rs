//! Where one Run's durable record lives beneath a worktree.

use std::io;
use std::path::{Path, PathBuf};

use crate::exec::resolve_exec_directory;

const RUN_DIRECTORY_ERROR: &str = "the Run directory is not inside the worktree";

/// Match the established report-path component rule for every Loop and Run id.
///
/// The result is always one ordinary path component. In particular, dots never
/// survive, so an input such as `../../etc` cannot name an ancestor.
pub(crate) fn safe_component(value: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == '_' {
                character
            } else {
                '-'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "item".to_string()
    } else {
        cleaned
    }
}

/// The owner of a Run's record: a Loop's directory, or no owner at all.
///
/// A Loop Run lives beside its Loop definition. A standalone Run (a managed
/// chat or a terminal agent) has no Loop, so its record is self-contained
/// under `.exec/runs/<run-id>/record/`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RecordBase<'a> {
    Loop(&'a str),
    Standalone,
}

impl RecordBase<'_> {
    /// Directory components from the worktree root to the Run's record.
    pub(crate) fn components(&self, run_id: &str) -> Vec<String> {
        let run_id = safe_component(run_id);
        match self {
            Self::Loop(slug) => vec![
                ".exec".into(),
                "loops".into(),
                safe_component(slug),
                "runs".into(),
                run_id,
            ],
            Self::Standalone => vec![".exec".into(), "runs".into(), run_id, "record".into()],
        }
    }

    /// Directory components of a named child of the Run's record.
    pub(crate) fn child_components(&self, run_id: &str, child: &str) -> Vec<String> {
        let mut components = self.components(run_id);
        components.push(child.to_owned());
        components
    }

    pub(crate) fn run_dir(&self, root: &Path, run_id: &str, create: bool) -> io::Result<PathBuf> {
        let components = self.components(run_id);
        let components: Vec<&str> = components.iter().map(String::as_str).collect();
        resolve_exec_directory(root, &components, create, RUN_DIRECTORY_ERROR)
    }

    /// Repository-relative path of the Run's terminal report.
    pub fn report_relative_path(&self, run_id: &str) -> String {
        match self {
            Self::Loop(slug) => super::report::relative_path(slug, run_id),
            Self::Standalone => format!(".exec/runs/{}/record/report.md", safe_component(run_id)),
        }
    }
}
