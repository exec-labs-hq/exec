//! Whether the previous run ended with a clean quit.
//!
//! A marker file exists exactly while the app runs. The exit path removes it, so a marker
//! found at launch means the last run crashed, was force quit, or was cut off by a shutdown.
//! That count against launches is the crash-free rate. It is kept apart from the crash
//! recorder, which must stay free of application state.

use std::fs;

use super::settings::Paths;

/// Marks this run as started. Returns whether the previous run never reached `end`.
pub(super) fn begin(paths: &Paths) -> bool {
    let marker = paths.running_marker();
    let previous_run_was_cut_off =
        fs::symlink_metadata(&marker).is_ok_and(|meta| meta.file_type().is_file());
    let _ = exec_runtime_metrics::write_private_atomic(&marker, b"");
    previous_run_was_cut_off
}

/// Marks this run as ended cleanly. Safe to call when nothing was started.
pub(super) fn end(paths: &Paths) {
    let _ = fs::remove_file(paths.running_marker());
    exec_runtime_metrics::sync_dir(paths.base());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> (tempfile::TempDir, Paths) {
        let dir = tempfile::tempdir().unwrap();
        let paths = Paths::new(dir.path().join("metrics"));
        (dir, paths)
    }

    #[test]
    fn a_first_launch_and_a_clean_quit_are_not_unclean() {
        let (_dir, paths) = paths();
        assert!(!begin(&paths), "nothing came before the first launch");
        end(&paths);
        assert!(!begin(&paths), "a clean quit leaves no marker behind");
    }

    #[test]
    fn a_run_that_never_ended_is_reported_once() {
        let (_dir, paths) = paths();
        assert!(!begin(&paths));
        assert!(begin(&paths), "the first run never reached end");
        end(&paths);
        assert!(!begin(&paths), "reported once, then the history is clean");
    }

    #[test]
    fn ending_when_nothing_started_is_harmless() {
        let (_dir, paths) = paths();
        end(&paths);
        assert!(!begin(&paths));
    }
}
