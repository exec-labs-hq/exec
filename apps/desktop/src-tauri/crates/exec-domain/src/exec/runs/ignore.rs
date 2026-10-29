//! The repository ignore rule for Loop Run records.

use std::io;
use std::path::Path;

use super::super::ensure_ignore_rule;

/// `.exec/runs/` holds Loop Run records and is never committed.
pub const RUNS_IGNORE_RULE: &str = "runs/";

/// Ensure the repository's `.exec/.gitignore` keeps Run records out of version
/// control. An existing ignore file is preserved and the rule is added once.
pub fn ensure_runs_ignore_rule(root: &Path) -> io::Result<bool> {
    ensure_ignore_rule(root, RUNS_IGNORE_RULE)
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    fn root() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("exec-runs-ignore-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn creates_the_ignore_file_with_only_the_runs_rule() {
        let root = root();
        assert!(ensure_runs_ignore_rule(&root).unwrap());
        assert!(fs::read_to_string(root.join(".exec/.gitignore"))
            .unwrap()
            .lines()
            .any(|line| line == RUNS_IGNORE_RULE));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn adds_the_run_rule_to_an_existing_exec_ignore_file_once() {
        let root = root();
        fs::create_dir(root.join(".exec")).unwrap();
        fs::write(root.join(".exec/.gitignore"), "user-cache/\n").unwrap();

        assert!(ensure_runs_ignore_rule(&root).unwrap());
        assert_eq!(
            fs::read_to_string(root.join(".exec/.gitignore")).unwrap(),
            "user-cache/\nruns/\n"
        );
        assert!(!ensure_runs_ignore_rule(&root).unwrap());

        fs::remove_dir_all(root).unwrap();
    }
}
