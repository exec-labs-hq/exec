//! Packaged Harness Host asset discovery.
//!
//! The daemon owns the Harness Host after M7, so it must resolve the compiled
//! Node application from the signed desktop bundle rather than from a checkout.

use std::path::{Path, PathBuf};

const HARNESS_RESOURCE_DIRECTORY: &str = "exec-harness";
pub const HARNESS_RESOURCE_DIR_ENV: &str = "EXEC_HARNESS_RESOURCE_DIR";
pub const STUDIO_RESOURCE_DIR_ENV: &str = "EXEC_STUDIO_RESOURCE_DIR";

const PACKAGED_CORE_ENTRYPOINTS: [&str; 4] = [
    "dist/harness-host/main.js",
    "dist/voice-input/main.js",
    "dist/harness-host/mcp/checkExecUiCli.js",
    "dist/harness-host/packs/pi/mcp/extension.js",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PackagedHarnessAssets {
    pub resource_root: PathBuf,
    pub core_root: PathBuf,
    pub node_binary: PathBuf,
    pub studio_root: Option<PathBuf>,
}

pub fn configure_packaged_harness_assets() {
    let explicit_override = std::env::var_os(HARNESS_RESOURCE_DIR_ENV)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    if cfg!(debug_assertions) && explicit_override.is_none() {
        return;
    }
    std::env::remove_var("EXEC_TS_ROOT");
    std::env::remove_var("EXEC_HARNESS_NODE_BINARY");
    std::env::remove_var(STUDIO_RESOURCE_DIR_ENV);
    let exe = std::env::current_exe().ok();
    if let Some(assets) = resolve_packaged_assets(exe.as_deref(), explicit_override.as_deref()) {
        std::env::set_var("EXEC_TS_ROOT", &assets.core_root);
        std::env::set_var("EXEC_HARNESS_NODE_BINARY", &assets.node_binary);
        if let Some(studio) = &assets.studio_root {
            std::env::set_var(STUDIO_RESOURCE_DIR_ENV, studio);
        }
    }
}

pub fn resolved_studio_resource_dir() -> Option<PathBuf> {
    if let Some(explicit) = std::env::var_os(STUDIO_RESOURCE_DIR_ENV) {
        let path = PathBuf::from(explicit);
        if is_regular_directory(&path) {
            return Some(path);
        }
    }
    let override_dir = std::env::var_os(HARNESS_RESOURCE_DIR_ENV)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let exe = std::env::current_exe().ok();
    resolve_packaged_assets(exe.as_deref(), override_dir.as_deref()).and_then(|a| a.studio_root)
}

fn verify_packaged_core_assets(core_root: &Path) -> bool {
    is_regular_directory(core_root)
        && PACKAGED_CORE_ENTRYPOINTS
            .iter()
            .all(|entrypoint| is_regular_file(&core_root.join(entrypoint)))
}

pub fn resolve_packaged_assets(
    executable: Option<&Path>,
    explicit_override: Option<&Path>,
) -> Option<PackagedHarnessAssets> {
    let roots = candidate_resource_roots(executable, explicit_override);
    for resource_root in roots {
        if !is_regular_directory(&resource_root) {
            continue;
        }
        let core_root = resource_root.join("core");
        let node_binary = resource_root.join("node");
        if verify_packaged_core_assets(&core_root) && is_executable_file(&node_binary) {
            let studio_candidate = resource_root.join("studio");
            let studio_root = is_regular_directory(&studio_candidate).then_some(studio_candidate);
            return Some(PackagedHarnessAssets {
                resource_root,
                core_root,
                node_binary,
                studio_root,
            });
        }
    }
    None
}

#[cfg(test)]
fn packaged_harness_assets_from(executable: &Path) -> Option<(PathBuf, PathBuf)> {
    resolve_packaged_assets(Some(executable), None).map(|a| (a.core_root, a.node_binary))
}

fn candidate_resource_roots(
    executable: Option<&Path>,
    explicit_override: Option<&Path>,
) -> Vec<PathBuf> {
    if let Some(override_dir) = explicit_override {
        return vec![override_dir.to_path_buf()];
    }
    let Some(exe) = executable else {
        return Vec::new();
    };
    let Some(exe_dir) = exe.parent() else {
        return Vec::new();
    };
    let mut roots = Vec::with_capacity(3);
    if let Some(bundle) = bundle_resource_root(exe) {
        roots.push(bundle);
    }
    if let Some(prefix) = exe_dir.parent() {
        roots.push(prefix.join("lib").join(HARNESS_RESOURCE_DIRECTORY));
    }
    roots.push(exe_dir.join(HARNESS_RESOURCE_DIRECTORY));
    roots
}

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

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.is_file() && !metadata.file_type().is_symlink())
        .unwrap_or(false)
}

fn is_regular_directory(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|metadata| metadata.is_dir() && !metadata.file_type().is_symlink())
        .unwrap_or(false)
}
#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{
        bundle_resource_root, packaged_harness_assets_from, resolve_packaged_assets,
        PACKAGED_CORE_ENTRYPOINTS,
    };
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

    #[test]
    fn linux_portable_and_override_bundles_resolve_core_node_and_studio() {
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("release/bin/execd");
        let lib_harness = dir.path().join("release/lib/exec-harness");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::create_dir_all(lib_harness.join("studio")).unwrap();
        for ep in PACKAGED_CORE_ENTRYPOINTS {
            let f = lib_harness.join("core").join(ep);
            std::fs::create_dir_all(f.parent().unwrap()).unwrap();
            std::fs::File::create(f).unwrap();
        }
        let node = lib_harness.join("node");
        std::fs::File::create(&node).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let resolved = resolve_packaged_assets(Some(&exe), None).expect("linux bundle");
        assert_eq!(resolved.core_root, lib_harness.join("core"));
        assert_eq!(resolved.node_binary, node);
        assert_eq!(resolved.studio_root, Some(lib_harness.join("studio")));

        let bad_override = dir.path().join("missing-override");
        assert_eq!(
            resolve_packaged_assets(Some(&exe), Some(&bad_override)),
            None
        );
        assert_eq!(
            resolve_packaged_assets(None, Some(&lib_harness)).map(|a| a.resource_root),
            Some(lib_harness)
        );
    }
}
