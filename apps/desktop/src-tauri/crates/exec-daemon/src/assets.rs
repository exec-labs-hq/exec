//! Packaged Harness Host asset discovery.
//!
//! The daemon owns the Harness Host after M7, so it must resolve the compiled
//! Node application from the signed desktop bundle rather than from a checkout.

#[cfg(any(not(debug_assertions), test))]
use std::path::{Path, PathBuf};

#[cfg(any(not(debug_assertions), test))]
const HARNESS_RESOURCE_DIRECTORY: &str = "exec-harness";

#[cfg(any(not(debug_assertions), test))]
const PACKAGED_CORE_ENTRYPOINTS: [&str; 4] = [
    "dist/harness-host/main.js",
    "dist/voice-input/main.js",
    "dist/harness-host/mcp/checkExecUiCli.js",
    "dist/harness-host/packs/pi/mcp/extension.js",
];

pub fn configure_packaged_harness_assets() {
    #[cfg(not(debug_assertions))]
    {
        std::env::remove_var("EXEC_TS_ROOT");
        std::env::remove_var("EXEC_HARNESS_NODE_BINARY");
        if let Some((core_root, node_binary)) = packaged_harness_assets() {
            std::env::set_var("EXEC_TS_ROOT", core_root);
            std::env::set_var("EXEC_HARNESS_NODE_BINARY", node_binary);
        }
    }
}

#[cfg(not(debug_assertions))]
fn packaged_harness_assets() -> Option<(PathBuf, PathBuf)> {
    let executable = std::env::current_exe().ok()?;
    packaged_harness_assets_from(&executable)
}

#[cfg(any(not(debug_assertions), test))]
fn verify_packaged_core_assets(core_root: &Path) -> bool {
    is_regular_directory(core_root)
        && PACKAGED_CORE_ENTRYPOINTS
            .iter()
            .all(|entrypoint| is_regular_file(&core_root.join(entrypoint)))
}

#[cfg(any(not(debug_assertions), test))]
fn packaged_harness_assets_from(executable: &Path) -> Option<(PathBuf, PathBuf)> {
    let resource_root = bundle_resource_root(executable)?;
    let core_root = resource_root.join("core");
    let node_binary = resource_root.join("node");
    (is_regular_directory(&resource_root)
        && verify_packaged_core_assets(&core_root)
        && is_executable_file(&node_binary))
    .then_some((core_root, node_binary))
}

#[cfg(any(not(debug_assertions), test))]
fn bundle_resource_root(executable: &Path) -> Option<PathBuf> {
    let macos_directory = executable.parent()?;
    (macos_directory.file_name()?.to_str()? == "MacOS")
        .then(|| {
            macos_directory
                .parent()
                .map(|contents| contents.join("Resources").join(HARNESS_RESOURCE_DIRECTORY))
        })
        .flatten()
}

#[cfg(any(not(debug_assertions), test))]
fn is_executable_file(path: &Path) -> bool {
    let Ok(metadata) = std::fs::symlink_metadata(path) else {
        return false;
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        metadata.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(any(not(debug_assertions), test))]
fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
        .unwrap_or(false)
}

#[cfg(any(not(debug_assertions), test))]
fn is_regular_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{bundle_resource_root, packaged_harness_assets_from, PACKAGED_CORE_ENTRYPOINTS};

    #[test]
    fn packaged_assets_live_only_under_the_app_bundle_resources_directory() {
        assert_eq!(
            bundle_resource_root(Path::new("/Applications/Exec.app/Contents/MacOS/execd")),
            Some(Path::new("/Applications/Exec.app/Contents/Resources/exec-harness").into())
        );
        assert_eq!(bundle_resource_root(Path::new("/tmp/execd")), None);
    }

    #[test]
    fn packaged_assets_require_regular_files_under_the_daemon_bundle() {
        let root = std::env::temp_dir().join(format!(
            "execd-assets-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        let executable = root.join("Exec.app/Contents/MacOS/execd");
        let resource = root.join("Exec.app/Contents/Resources/exec-harness");
        let core = resource.join("core");
        let node = resource.join("node");
        for entrypoint in PACKAGED_CORE_ENTRYPOINTS {
            let file = core.join(entrypoint);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::File::create(file).unwrap();
        }
        std::fs::File::create(&node).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        assert_eq!(
            packaged_harness_assets_from(&executable),
            Some((core.clone(), node.clone()))
        );
        for entrypoint in PACKAGED_CORE_ENTRYPOINTS {
            let file = core.join(entrypoint);
            std::fs::remove_file(&file).unwrap();
            assert_eq!(
                packaged_harness_assets_from(&executable),
                None,
                "missing {entrypoint} must fail packaged asset verification"
            );
            std::fs::File::create(&file).unwrap();
        }
        std::fs::remove_file(&node).unwrap();
        std::fs::create_dir(&node).unwrap();
        assert_eq!(packaged_harness_assets_from(&executable), None);
        std::fs::remove_dir_all(root).unwrap();
    }
}
