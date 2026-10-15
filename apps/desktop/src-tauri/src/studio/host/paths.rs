use std::ffi::OsString;
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

#[derive(Clone)]
pub(crate) struct Launch {
    pub(crate) program: PathBuf,
    pub(crate) arguments: Vec<OsString>,
    pub(crate) directory: PathBuf,
}

pub(crate) fn resolve() -> Result<Launch, ServiceError> {
    if let Ok(executable) = std::env::current_exe() {
        if let Some(macos) = executable
            .parent()
            .filter(|path| path.file_name().is_some_and(|name| name == "MacOS"))
        {
            let resources = macos
                .parent()
                .ok_or_else(super::errors::unavailable)?
                .join("Resources/exec-harness");
            let directory = resources.join("studio");
            let program = resources.join("node");
            for path in [
                program.clone(),
                directory.join("host.mjs"),
                directory.join("realm.js"),
                directory.join("node_modules/canvaskit-wasm/bin/full/canvaskit.wasm"),
            ] {
                if !regular(&path) {
                    return Err(super::errors::unavailable());
                }
            }
            return Ok(Launch {
                program,
                arguments: vec![directory.join("host.mjs").into_os_string()],
                directory,
            });
        }
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .ok_or_else(super::errors::unavailable)?
        .join("packages/studio");
    let entry = root.join("packages/host/scripts/dev.mjs");
    if !regular(&entry) {
        return Err(super::errors::unavailable());
    }
    let program = std::env::var_os("PATH")
        .and_then(|paths| {
            std::env::split_paths(&paths)
                .take(256)
                .map(|path| path.join("node"))
                .find(|path| path.is_file())
        })
        .and_then(|path| path.canonicalize().ok())
        .filter(|path| regular(path))
        .ok_or_else(super::errors::unavailable)?;
    Ok(Launch {
        program,
        arguments: vec![entry.into_os_string()],
        directory: root,
    })
}

fn regular(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
}
