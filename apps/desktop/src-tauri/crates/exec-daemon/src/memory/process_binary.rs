use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

pub(super) fn resolve_binary() -> Result<PathBuf, ServiceError> {
    if let Some(path) = std::env::var_os("EXEC_MEMORYD_BINARY") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Ok(path);
        }
    }
    if let Ok(executable) = std::env::current_exe() {
        let sibling = executable.with_file_name("exec-memoryd");
        if sibling.is_file() {
            return Ok(sibling);
        }
        if let Some(parent) = executable.parent() {
            let sibling = parent.join("exec-memoryd");
            if sibling.is_file() {
                return Ok(sibling);
            }
        }
    }
    let debug = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("target/debug/exec-memoryd"))
        .unwrap_or_else(|| PathBuf::from("exec-memoryd"));
    Ok(if debug.is_file() {
        debug
    } else {
        PathBuf::from("exec-memoryd")
    })
}
