//! Hermes has no config-file override in installed releases. Its supported YAML
//! setter edits a private copy; only an unchanged, pinned original is replaced.
#![cfg(unix)]

use super::browser_mcp_fs::Directory;
use crate::common::{
    bounded_command::{run_bounded, BoundedOutput},
    login_env::login_environment,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap, fs::Permissions, io::Write, path::Path, process::Command, time::Duration,
};

#[path = "hermes_mcp_home.rs"]
mod home;

const MAX_BYTES: u64 = 1_048_576;
const KEY: &str = "mcp_servers.exec-native";

pub(super) fn prepare(
    program: &Path,
    stub: &Path,
    socket: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let login = login_environment();
    let mut environment: BTreeMap<String, String> = login
        .child_variables()
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect();
    environment.insert(
        "PATH".into(),
        login.child_path().to_string_lossy().into_owned(),
    );
    prepare_with_environment(program, stub, socket, &environment)
}

fn prepare_with_environment(
    program: &Path,
    stub: &Path,
    socket: Option<&str>,
    environment: &BTreeMap<String, String>,
) -> Result<std::path::PathBuf, String> {
    if !program.is_absolute()
        || !stub.is_absolute()
        || stub.to_str().is_none()
        || stub.as_os_str().len() > 4096
        || socket.is_some_and(|value| !Path::new(value).is_absolute() || value.len() > 4096)
    {
        return Err(unavailable());
    }
    let home = home::resolve(program, environment)?;
    let directory = Directory::open_worktree(&home).map_err(|_| unavailable())?;
    lock(&directory)?;
    let snapshot = directory
        .read_regular("config.yaml", MAX_BYTES)
        .map_err(|_| unavailable())?;
    let raw = snapshot.as_ref().map(|(bytes, _)| bytes.as_slice());
    let private = tempfile::Builder::new()
        .prefix("exec-hermes-")
        .tempdir_in("/tmp")
        .map_err(|_| unavailable())?;
    share_runtime(&home, private.path(), environment)?;
    let copy = Directory::open_worktree(private.path()).map_err(|_| unavailable())?;
    let mut initial = copy
        .create_temporary("config.yaml")
        .map_err(|_| unavailable())?;
    initial
        .file
        .write_all(raw.unwrap_or(b"{}\n"))
        .map_err(|_| unavailable())?;
    initial.file.sync_all().map_err(|_| unavailable())?;
    let expected = json!({"command":stub,"args":[],"env":{"EXEC_MCP_SOCKET":"${EXEC_MCP_SOCKET}"}});
    let mut resolved = expected.clone();
    if let Some(socket) = socket {
        resolved["env"]["EXEC_MCP_SOCKET"] = json!(socket);
    }
    let invoke = |args: &[String]| -> Result<BoundedOutput, String> {
        let mut command = Command::new(program);
        command
            .envs(environment)
            .env("HERMES_HOME", private.path())
            .env("HERMES_DISABLE_LAZY_INSTALLS", "1");
        // A newer Hermes must not redirect this private edit back to a user file.
        for key in [
            "HERMES_PROFILE",
            "HERMES_CONFIG",
            "HERMES_CONFIG_PATH",
            "HERMES_ENV",
            "HERMES_ENV_PATH",
            "EXEC_MCP_TOKEN",
            "EXEC_MCP_SOCKET",
        ] {
            command.env_remove(key);
        }
        if let Some(socket) = socket {
            command.env("EXEC_MCP_SOCKET", socket);
        }
        command.args(args);
        let output =
            run_bounded(command, Duration::from_secs(5), 65_536).map_err(|_| unavailable())?;
        if output.timed_out || output.truncated {
            return Err(unavailable());
        }
        Ok(output)
    };
    let query = ["config".into(), "get".into(), KEY.into(), "--json".into()];
    let original = invoke(&query)?;
    if original.is_success() {
        if !matches_entry(&original.stdout, &resolved)
            || !unchanged(&directory, raw, snapshot.as_ref().map(|(_, mode)| mode))?
        {
            return Err(unavailable());
        }
        return Ok(home);
    }
    // Only this exact, documented absence permits adding our name. Bad YAML,
    // unsupported versions, and all other getter failures remain untouched.
    if original.exit_code != Some(1)
        || !original.stdout.is_empty()
        || std::str::from_utf8(&original.stderr).ok().map(str::trim)
            != Some("Config key not set: mcp_servers.exec-native")
    {
        return Err(unavailable());
    }
    let update = invoke(&[
        "config".into(),
        "set".into(),
        KEY.into(),
        expected.to_string(),
    ])?;
    if !update.is_success() {
        return Err(unavailable());
    }
    let verified = invoke(&query)?;
    if !verified.is_success() || !matches_entry(&verified.stdout, &resolved) {
        return Err(unavailable());
    }
    let (bytes, _) = copy
        .read_regular("config.yaml", MAX_BYTES)
        .map_err(|_| unavailable())?
        .ok_or_else(unavailable)?;
    commit(
        &directory,
        &bytes,
        raw,
        snapshot.as_ref().map(|(_, mode)| mode),
    )?;
    Ok(home)
}

/// Only dependency selection/leases are shared. Config, auth, .env and sessions
/// stay private, and disabled lazy installs cannot provision or update the runtime.
fn share_runtime(
    home: &Path,
    private: &Path,
    environment: &BTreeMap<String, String>,
) -> Result<(), String> {
    let canonical = home.canonicalize().map_err(|_| unavailable())?;
    let native = environment
        .get("HOME")
        .map(|home| {
            Path::new(home).join(format!(
                ".hermes{}",
                environment
                    .get("HERMES_DATA_DIR_SUFFIX")
                    .map(String::as_str)
                    .unwrap_or("")
            ))
        })
        .and_then(|path| path.canonicalize().ok());
    let root = native
        .as_deref()
        .filter(|root| canonical.starts_with(root))
        .unwrap_or_else(|| {
            if canonical
                .parent()
                .is_some_and(|path| path.ends_with("profiles"))
            {
                canonical
                    .parent()
                    .and_then(Path::parent)
                    .unwrap_or(&canonical)
            } else {
                &canonical
            }
        });
    let installs = root.join("installs");
    match std::fs::symlink_metadata(&installs) {
        Ok(_) => {
            let target = installs.canonicalize().map_err(|_| unavailable())?;
            if !target.is_dir() {
                return Err(unavailable());
            }
            std::os::unix::fs::symlink(target, private.join("installs")).map_err(|_| unavailable())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(unavailable()),
    }
}

fn matches_entry(raw: &[u8], expected: &Value) -> bool {
    let Ok(mut value) = serde_json::from_slice::<Value>(raw) else {
        return false;
    };
    if let Some(object) = value.as_object_mut() {
        // Hermes omits empty args when its own MCP add command writes a server.
        if !object.contains_key("args") {
            object.insert("args".into(), json!([]));
        }
    }
    &value == expected
}

fn unchanged(
    directory: &Directory,
    snapshot: Option<&[u8]>,
    mode: Option<&Permissions>,
) -> Result<bool, String> {
    use std::os::unix::fs::PermissionsExt;
    let current = directory
        .read_regular("config.yaml", MAX_BYTES)
        .map_err(|_| unavailable())?;
    Ok(current.as_ref().map(|(raw, _)| raw.as_slice()) == snapshot
        && current.as_ref().map(|(_, mode)| mode.mode()) == mode.map(PermissionsExt::mode))
}

fn commit(
    directory: &Directory,
    bytes: &[u8],
    snapshot: Option<&[u8]>,
    mode: Option<&Permissions>,
) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mut temporary = directory
        .create_temporary(&format!(".exec-hermes-{}", uuid::Uuid::new_v4()))
        .map_err(|_| unavailable())?;
    let result = (|| {
        temporary.file.write_all(bytes).map_err(|_| unavailable())?;
        temporary
            .file
            .set_permissions(Permissions::from_mode(
                mode.map_or(0o600, |value| value.mode() & 0o777),
            ))
            .map_err(|_| unavailable())?;
        temporary.file.sync_all().map_err(|_| unavailable())?;
        if !unchanged(directory, snapshot, mode)? {
            return Err(unavailable());
        }
        directory
            .replace(&temporary, "config.yaml")
            .map_err(|_| unavailable())?;
        directory.sync();
        Ok(())
    })();
    if result.is_err() {
        directory.remove(&temporary);
    }
    result
}

fn lock(directory: &Directory) -> Result<(), String> {
    for attempt in 0..50 {
        match directory.try_lock() {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                if attempt < 49 {
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
            Err(_) => return Err(unavailable()),
        }
    }
    Err(unavailable())
}
fn unavailable() -> String {
    "Hermes's Exec tools could not be configured securely.".to_owned()
}

#[cfg(test)]
#[path = "hermes_mcp_tests.rs"]
mod tests;
