use super::*;

/// Resolve the `exec-core` package root the host runs from.
pub fn resolve_core_root() -> Result<PathBuf, String> {
    if let Some(root) = std::env::var_os("EXEC_TS_ROOT") {
        return Ok(PathBuf::from(root));
    }
    let mut starts: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            starts.push(dir.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        starts.push(cwd);
    }
    for start in &starts {
        let mut dir: Option<&Path> = Some(start);
        while let Some(current) = dir {
            for candidate in [current.to_path_buf(), current.join("packages/core")] {
                if is_exec_core(&candidate.join("package.json")) {
                    return Ok(candidate);
                }
            }
            dir = current.parent();
        }
    }
    Err("could not locate the Exec core package; set EXEC_TS_ROOT".into())
}

pub(super) fn is_exec_core(package_json: &Path) -> bool {
    std::fs::read_to_string(package_json)
        .ok()
        .and_then(|contents| serde_json::from_str::<serde_json::Value>(&contents).ok())
        .and_then(|value| {
            value
                .get("name")
                .and_then(serde_json::Value::as_str)
                .map(|name| name == "exec-core")
        })
        .unwrap_or(false)
}
