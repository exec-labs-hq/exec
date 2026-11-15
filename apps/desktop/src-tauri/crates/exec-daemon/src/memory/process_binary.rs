use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

pub(super) fn resolve_binary() -> Result<PathBuf, ServiceError> {
    Ok(resolve_workspace_binary(
        "exec-memoryd",
        Some("EXEC_MEMORYD_BINARY"),
    ))
}

/// Locate a sibling or workspace-built helper binary (`exec-memoryd`, `exec-mcp`).
/// Checks an optional environment override first, then `current_exe()`'s directory
/// and `deps/` parent profile directory (covering relocated `CARGO_TARGET_DIR`
/// test binaries), then `<workspace>/target/debug/<name>`.
pub fn resolve_workspace_binary(name: &str, env_var: Option<&str>) -> PathBuf {
    let explicit = env_var.and_then(std::env::var_os);
    let current_exe = std::env::current_exe().ok();
    let workspace_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent);
    resolve_binary_with(
        name,
        explicit.as_deref(),
        current_exe.as_deref(),
        workspace_root,
    )
}

fn resolve_binary_with(
    name: &str,
    explicit: Option<&OsStr>,
    current_exe: Option<&Path>,
    workspace_root: Option<&Path>,
) -> PathBuf {
    if let Some(path) = explicit.filter(|p| !p.is_empty()) {
        let path = PathBuf::from(path);
        if path.is_file() {
            return path;
        }
    }
    if let Some(executable) = current_exe {
        let sibling = executable.with_file_name(name);
        if sibling.is_file() {
            return sibling;
        }
        if let Some(parent) = executable.parent() {
            let direct = parent.join(name);
            if direct.is_file() {
                return direct;
            }
            let profile_root = parent
                .parent()
                .filter(|_| parent.file_name() == Some(OsStr::new("deps")));
            if let Some(root) = profile_root {
                let candidate = root.join(name);
                if candidate.is_file() {
                    return candidate;
                }
            }
        }
    }
    if let Some(root) = workspace_root {
        let debug = root.join("target/debug").join(name);
        if debug.is_file() {
            return debug;
        }
    }
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::fs;

    use super::resolve_binary_with;

    #[test]
    fn resolves_binary_from_deps_parent_profile_directory() {
        let temp = tempfile::tempdir().unwrap();
        let profile_dir = temp.path().join("relocated-target/debug");
        let deps_dir = profile_dir.join("deps");
        fs::create_dir_all(&deps_dir).unwrap();
        let test_exe = deps_dir.join("exec_daemon-123456");
        let memoryd = profile_dir.join("exec-memoryd");
        fs::write(&test_exe, b"test").unwrap();
        fs::write(&memoryd, b"memoryd").unwrap();

        let resolved =
            resolve_binary_with("exec-memoryd", None, Some(&test_exe), Some(temp.path()));
        assert_eq!(resolved, memoryd);
    }

    #[test]
    fn ignores_empty_explicit_override_and_falls_back_to_workspace_debug_binary() {
        let temp = tempfile::tempdir().unwrap();
        let workspace = temp.path().join("workspace");
        let default_bin = workspace.join("target/debug/exec-memoryd");
        fs::create_dir_all(default_bin.parent().unwrap()).unwrap();
        fs::write(&default_bin, b"default").unwrap();

        let resolved =
            resolve_binary_with("exec-memoryd", Some(OsStr::new("")), None, Some(&workspace));
        assert_eq!(resolved, default_bin);
    }
}
