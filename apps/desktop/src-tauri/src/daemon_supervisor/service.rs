//! One macOS login-session daemon. Console lifetime does not own this service.
mod spec;
#[cfg(test)]
mod tests;

use super::{daemon_binary, engine_unavailable, DaemonSupervisor};
use exec_domain::reliability::ServiceError;
use sha2::{Digest, Sha256};
use spec::LaunchSpec;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const COMMAND_WAIT: Duration = Duration::from_secs(3);

pub(super) fn managed_background() -> bool {
    ownership(
        cfg!(target_os = "macos"),
        cfg!(debug_assertions),
        crate::qa::enabled(),
    )
}
fn ownership(macos: bool, development: bool, isolated_qa: bool) -> bool {
    macos && !development && !isolated_qa
}

pub(super) fn ensure(supervisor: &DaemonSupervisor) -> Result<(), ServiceError> {
    let spec = configured(supervisor)?;
    let path = plist_path(supervisor, &spec);
    let changed = fs::read(&path).ok().as_deref() != Some(spec.plist.as_bytes());
    if changed && loaded(&spec.target) {
        run("/bin/launchctl", &["bootout", &spec.target])?;
    }
    if changed {
        write_plist(&path, &spec.plist)?;
    }
    if !loaded(&spec.target) {
        let domain = format!("gui/{}", unsafe { libc::geteuid() });
        let result = run(
            "/bin/launchctl",
            &[
                "bootstrap",
                &domain,
                path.to_str().ok_or_else(engine_unavailable)?,
            ],
        );
        // A concurrent Console can register the exact same service first.
        if result.is_err() && !loaded(&spec.target) {
            return result;
        }
    }
    Ok(())
}

pub(super) fn restart(supervisor: &DaemonSupervisor) -> Result<(), ServiceError> {
    let spec = configured(supervisor)?;
    if loaded(&spec.target) {
        run("/bin/launchctl", &["bootout", &spec.target])?;
    }
    ensure(supervisor)
}

fn configured(supervisor: &DaemonSupervisor) -> Result<LaunchSpec, ServiceError> {
    let binary = daemon_binary()?;
    // Service registration is only valid for a signed packaged executable.
    let bundle = binary
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent);
    if !bundle.is_some_and(|path| path.extension().is_some_and(|extension| extension == "app")) {
        return Err(engine_unavailable());
    }
    run(
        "/usr/bin/codesign",
        &[
            "--verify",
            "--strict",
            binary.to_str().ok_or_else(engine_unavailable)?,
        ],
    )?;
    Ok(LaunchSpec::new(
        &binary,
        &supervisor.data_root,
        &supervisor.home_root,
        unsafe { libc::geteuid() },
        &build_identity(&binary)?,
    ))
}

fn plist_path(supervisor: &DaemonSupervisor, spec: &LaunchSpec) -> PathBuf {
    supervisor
        .home_root
        .join("Library/LaunchAgents")
        .join(format!("{}.plist", spec.label))
}
fn loaded(target: &str) -> bool {
    run("/bin/launchctl", &["print", target]).is_ok()
}

fn run(program: &str, args: &[&str]) -> Result<(), ServiceError> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| engine_unavailable())?;
    let deadline = Instant::now() + COMMAND_WAIT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return status
                    .success()
                    .then_some(())
                    .ok_or_else(engine_unavailable)
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let reap = Instant::now() + Duration::from_millis(250);
                while Instant::now() < reap && matches!(child.try_wait(), Ok(None)) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                return Err(engine_unavailable());
            }
        }
    }
}

fn write_plist(path: &Path, plist: &str) -> Result<(), ServiceError> {
    let directory = path.parent().ok_or_else(engine_unavailable)?;
    fs::create_dir_all(directory).map_err(|_| engine_unavailable())?;
    let temporary = directory.join(format!(".execd-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&temporary)
            .map_err(|_| engine_unavailable())?;
        file.write_all(plist.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| engine_unavailable())?;
        fs::rename(&temporary, path).map_err(|_| engine_unavailable())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

fn build_identity(binary: &Path) -> Result<String, ServiceError> {
    let mut file = fs::File::open(binary).map_err(|_| engine_unavailable())?;
    if file.metadata().map_err(|_| engine_unavailable())?.len() > 256 * 1024 * 1024 {
        return Err(engine_unavailable());
    }
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|_| engine_unavailable())?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
