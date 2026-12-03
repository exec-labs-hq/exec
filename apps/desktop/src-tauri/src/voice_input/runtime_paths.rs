//! Select development or bundled Voice Input process assets.

use std::path::{Path, PathBuf};

pub(super) struct VoiceInputLaunch {
    pub(super) core_root: PathBuf,
    pub(super) program: PathBuf,
    pub(super) entrypoint: PathBuf,
    pub(super) engine_path: PathBuf,
    pub(super) force_staged_engine: bool,
}

pub(super) fn resolve_voice_input_launch() -> Result<VoiceInputLaunch, String> {
    if let Ok(executable) = std::env::current_exe() {
        if let Some(resource_root) = bundle_resource_root(&executable) {
            return packaged_voice_input_launch(resource_root);
        }
    }
    let core_root = resolve_core_root()?;
    Ok(development_voice_input_launch(core_root))
}

fn development_voice_input_launch(core_root: PathBuf) -> VoiceInputLaunch {
    VoiceInputLaunch {
        program: core_root.join("node_modules/.bin/tsx"),
        entrypoint: core_root.join("src/voice-input/main.ts"),
        engine_path: bundled_audio_engine_path(&core_root),
        core_root,
        force_staged_engine: false,
    }
}

fn packaged_voice_input_launch(resource_root: PathBuf) -> Result<VoiceInputLaunch, String> {
    let core_root = resource_root.join("core");
    let program = resource_root.join("node");
    let entrypoint = core_root.join("dist/voice-input/main.js");
    let engine_path = bundled_audio_engine_path(&core_root);
    if !is_regular_directory(&core_root)
        || !is_executable_regular_file(&program)
        || !is_regular_file(&entrypoint)
        || !is_executable_regular_file(&engine_path)
    {
        return Err("the bundled Voice Input runtime is unavailable".to_string());
    }
    Ok(VoiceInputLaunch {
        core_root,
        program,
        entrypoint,
        engine_path,
        force_staged_engine: true,
    })
}

fn bundle_resource_root(executable: &Path) -> Option<PathBuf> {
    let macos_directory = executable.parent()?;
    if macos_directory.file_name()?.to_str()? != "MacOS" {
        return None;
    }
    macos_directory
        .parent()
        .map(|contents| contents.join("Resources").join("exec-harness"))
}

fn resolve_core_root() -> Result<PathBuf, String> {
    if let Some(root) = std::env::var_os("EXEC_TS_ROOT") {
        return Ok(PathBuf::from(root));
    }
    let mut starts = Vec::new();
    if let Ok(executable) = std::env::current_exe() {
        if let Some(directory) = executable.parent() {
            starts.push(directory.to_path_buf());
        }
    }
    if let Ok(directory) = std::env::current_dir() {
        starts.push(directory);
    }
    for start in &starts {
        let mut directory = Some(start.as_path());
        while let Some(candidate_root) = directory {
            for candidate in [
                candidate_root.to_path_buf(),
                candidate_root.join("packages/core"),
            ] {
                if package_is_exec_core(&candidate.join("package.json")) {
                    return Ok(candidate);
                }
            }
            directory = candidate_root.parent();
        }
    }
    Err("could not locate packages/core; set EXEC_TS_ROOT".to_string())
}

fn bundled_audio_engine_path(core_root: &Path) -> PathBuf {
    core_root
        .parent()
        .unwrap_or(core_root)
        .join("engine/target/release/exec-audiod")
}

fn package_is_exec_core(path: &Path) -> bool {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("name")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
        })
        .as_deref()
        == Some("exec-core")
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

fn is_executable_regular_file(path: &Path) -> bool {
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

pub(super) fn configure_oss_endpoint(
    command: &mut std::process::Command,
    data_root: Option<&std::path::Path>,
) {
    if !crate::oss::is_oss_mode() {
        return;
    }
    use exec_domain::cloud_api::oss_endpoint::{
        packaged_oss_requires_endpoint, resolve_endpoint_file_path, ENV_OSS_API_ENDPOINT_FILE,
        ENV_OSS_REQUIRE_MANAGED_ENDPOINT,
    };
    if let Some(endpoint) = resolve_endpoint_file_path(data_root) {
        command.env(ENV_OSS_API_ENDPOINT_FILE, endpoint);
    }
    let dev_supervised = cfg!(debug_assertions)
        && std::env::var("EXEC_OSS_SUPERVISE_BACKEND").is_ok_and(|value| value.trim() == "1");
    let required = if packaged_oss_requires_endpoint() || dev_supervised {
        "1"
    } else {
        "0"
    };
    command.env(ENV_OSS_REQUIRE_MANAGED_ENDPOINT, required);
}

#[cfg(test)]
mod tests {
    use super::{
        bundle_resource_root, bundled_audio_engine_path, development_voice_input_launch,
        packaged_voice_input_launch,
    };
    use std::path::Path;

    #[test]
    fn bundled_audio_engine_path_uses_exec_audiod() {
        assert_eq!(
            bundled_audio_engine_path(Path::new("/repo/packages/core")),
            Path::new("/repo/packages/engine/target/release/exec-audiod")
        );
    }

    #[test]
    fn bundled_audio_engine_path_is_canonical_for_staged_core() {
        assert_eq!(
            bundled_audio_engine_path(Path::new(
                "/Applications/Exec.app/Contents/Resources/exec-harness/core"
            )),
            Path::new(
                "/Applications/Exec.app/Contents/Resources/exec-harness/engine/target/release/exec-audiod"
            )
        );
    }

    #[test]
    fn development_launch_preserves_the_tsx_source_entrypoint() {
        let launch = development_voice_input_launch(Path::new("/repo/packages/core").into());
        assert_eq!(
            launch.program,
            Path::new("/repo/packages/core/node_modules/.bin/tsx")
        );
        assert_eq!(
            launch.entrypoint,
            Path::new("/repo/packages/core/src/voice-input/main.ts")
        );
        assert_eq!(
            launch.engine_path,
            Path::new("/repo/packages/engine/target/release/exec-audiod")
        );
        assert!(!launch.force_staged_engine);
    }

    #[test]
    fn packaged_launch_uses_only_staged_node_dist_and_engine() {
        let root = std::env::temp_dir().join(format!(
            "voice-input-assets-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let executable = root.join("Exec.app/Contents/MacOS/Exec");
        let resource_root = bundle_resource_root(&executable).unwrap();
        let core = resource_root.join("core");
        let node = resource_root.join("node");
        let entrypoint = core.join("dist/voice-input/main.js");
        let engine = resource_root.join("engine/target/release/exec-audiod");
        std::fs::create_dir_all(entrypoint.parent().unwrap()).unwrap();
        std::fs::create_dir_all(engine.parent().unwrap()).unwrap();
        std::fs::File::create(&entrypoint).unwrap();
        std::fs::File::create(&node).unwrap();
        std::fs::File::create(&engine).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;

            std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
            std::fs::set_permissions(&engine, std::fs::Permissions::from_mode(0o755)).unwrap();
        }

        let launch = packaged_voice_input_launch(resource_root).unwrap();
        assert_eq!(launch.core_root, core);
        assert_eq!(launch.program, node);
        assert_eq!(launch.entrypoint, entrypoint);
        assert_eq!(launch.engine_path, engine);
        assert!(launch.force_staged_engine);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn configure_oss_endpoint_does_not_leak_oss_env_into_commercial_mode() {
        crate::oss::with_test_oss_mode(Some(false), || {
            let mut cmd = std::process::Command::new("/usr/bin/true");
            super::configure_oss_endpoint(&mut cmd, Some(Path::new("/tmp/exec-data")));
            let envs: Vec<_> = cmd.get_envs().map(|(k, _)| k.to_os_string()).collect();
            assert!(
                !envs.iter().any(|k| k == "EXEC_OSS_API_ENDPOINT_FILE"),
                "Commercial voice host must not inherit OSS endpoint discovery env"
            );
        });
    }
}
