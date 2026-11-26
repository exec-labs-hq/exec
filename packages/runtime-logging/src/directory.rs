use std::path::PathBuf;

const DIRECTORY_ENV: &str = "EXEC_LOG_DIR";

/// Where every Exec process writes its logs: `EXEC_LOG_DIR` when set, otherwise
/// the platform's per-user log location. Each process resolves it on its own, so
/// no spawn site has to pass it down.
pub fn default_directory() -> Option<PathBuf> {
    resolve(
        std::env::var_os(DIRECTORY_ENV).map(PathBuf::from),
        std::env::var_os("HOME").map(PathBuf::from),
        std::env::var_os("XDG_STATE_HOME").map(PathBuf::from),
    )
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
        return home.map(|home| home.join("Library/Logs/Exec"));
    }
    xdg_state
        .or_else(|| home.map(|home| home.join(".local/state")))
        .map(|state| state.join("exec/logs"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_wins_and_empty_override_is_ignored() {
        let home = Some(PathBuf::from("/home/a"));
        assert_eq!(
            resolve(Some("/tmp/x".into()), home.clone(), None),
            Some(PathBuf::from("/tmp/x"))
        );
        assert_ne!(resolve(Some("".into()), home, None), Some("".into()));
    }

    #[test]
    fn no_home_means_no_file_logging() {
        assert_eq!(resolve(None, None, None), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_uses_the_library_logs_folder() {
        assert_eq!(
            resolve(None, Some("/Users/a".into()), None),
            Some(PathBuf::from("/Users/a/Library/Logs/Exec"))
        );
    }
}
