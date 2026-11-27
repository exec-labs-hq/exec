use std::path::PathBuf;

const DIRECTORY_ENV: &str = "EXEC_METRICS_DIR";

/// Where Exec keeps metrics state: `EXEC_METRICS_DIR` when set, otherwise the
/// platform's per-user state location. Each process resolves it on its own, so
/// no spawn site has to pass it down. Spool files go in its `spool` child.
pub fn default_directory() -> Option<PathBuf> {
    resolve(
        std::env::var_os(DIRECTORY_ENV).map(PathBuf::from),
        std::env::var_os("HOME").map(PathBuf::from),
        std::env::var_os("XDG_STATE_HOME").map(PathBuf::from),
    )
}

/// The directory child processes write their deltas into.
pub fn spool_directory(base: &std::path::Path) -> PathBuf {
    base.join("spool")
}

fn resolve(
    override_directory: Option<PathBuf>,
    home: Option<PathBuf>,
    xdg_state: Option<PathBuf>,
) -> Option<PathBuf> {
    if let Some(directory) = override_directory.filter(|path| !path.as_os_str().is_empty()) {
        return Some(directory);
    }
    if cfg!(target_os = "macos") {
        return home.map(|home| home.join("Library/Application Support/Exec/Metrics"));
    }
    xdg_state
        .or_else(|| home.map(|home| home.join(".local/state")))
        .map(|state| state.join("exec/metrics"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_wins_and_an_empty_override_is_ignored() {
        let home = Some(PathBuf::from("/home/a"));
        assert_eq!(
            resolve(Some("/tmp/x".into()), home.clone(), None),
            Some(PathBuf::from("/tmp/x"))
        );
        let fallback = resolve(Some("".into()), home, None).unwrap();
        assert!(fallback.starts_with("/home/a"));
        assert!(fallback.ends_with(if cfg!(target_os = "macos") {
            "Exec/Metrics"
        } else {
            "exec/metrics"
        }));
    }

    #[test]
    fn no_home_and_no_override_means_no_directory() {
        assert_eq!(resolve(None, None, None), None);
    }

    #[test]
    fn spool_is_a_child_of_the_base() {
        assert_eq!(
            spool_directory(std::path::Path::new("/m")),
            PathBuf::from("/m/spool")
        );
    }
}
