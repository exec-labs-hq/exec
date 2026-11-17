//! Ask Hermes itself: sticky profiles resolve before its read-only config path command.
use super::super::browser_mcp_fs::Directory;
use crate::common::bounded_command::run_bounded;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

pub(super) fn resolve(
    program: &Path,
    environment: &BTreeMap<String, String>,
) -> Result<PathBuf, String> {
    let mut command = Command::new(program);
    command
        .envs(environment)
        .env("HERMES_DISABLE_LAZY_INSTALLS", "1")
        .env_remove("EXEC_MCP_TOKEN")
        .args(["config", "path"]);
    let output = run_bounded(command, Duration::from_secs(5), 8192).map_err(|_| unavailable())?;
    if !output.is_success() || output.truncated {
        return Err(unavailable());
    }
    resolved_path(&output.stdout)
}

fn resolved_path(raw: &[u8]) -> Result<PathBuf, String> {
    let text = std::str::from_utf8(raw).map_err(|_| unavailable())?.trim();
    if text.lines().count() != 1 || text.len() > 4096 || text.contains('\0') {
        return Err(unavailable());
    }
    let file = Path::new(text);
    if !file.is_absolute() || file.file_name() != Some(std::ffi::OsStr::new("config.yaml")) {
        return Err(unavailable());
    }
    let home = file.parent().ok_or_else(unavailable)?;
    // Pin a real directory before accepting the vendor-selected profile.
    let _directory = Directory::open_worktree(home).map_err(|_| unavailable())?;
    Ok(home.to_path_buf())
}
fn unavailable() -> String {
    "Hermes's active profile could not be opened securely.".into()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn vendor_profile_path_requires_one_absolute_config_in_a_real_directory() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("config.yaml");
        assert_eq!(
            resolved_path(format!("{}\n", path.display()).as_bytes()).unwrap(),
            root.path()
        );
        for value in [
            "",
            "relative/config.yaml",
            "/missing-profile/config.yaml",
            "/tmp/other.yaml",
            "/tmp/config.yaml\nextra",
        ] {
            assert!(resolved_path(value.as_bytes()).is_err());
        }
        std::os::unix::fs::symlink(root.path(), root.path().join("alias")).unwrap();
        assert!(
            resolved_path(format!("{}/alias/config.yaml", root.path().display()).as_bytes())
                .is_err()
        );
    }
}
