//! One macOS login-session daemon. A full OSS Quit unloads its job.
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
use std::process::{Command, ExitStatus, Stdio};
use std::sync::TryLockError;
use std::time::{Duration, Instant};

const COMMAND_WAIT: Duration = Duration::from_secs(3);
const RETIRE_POLL: Duration = Duration::from_millis(50);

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

pub(super) fn stops_on_full_quit(managed: bool, oss: bool, restart: bool) -> bool {
    managed && oss && !restart
}

pub(super) fn ensure(supervisor: &DaemonSupervisor) -> Result<(), ServiceError> {
    let _registration = supervisor
        .registration
        .lock()
        .map_err(|_| engine_unavailable())?;
    ensure_registered(supervisor)
}

fn ensure_registered(supervisor: &DaemonSupervisor) -> Result<(), ServiceError> {
    supervisor.require_open()?;
    let spec = configured(supervisor)?;
    let path = plist_path(&supervisor.home_root, &spec.label);
    let changed = fs::read(&path).ok().as_deref() != Some(spec.plist.as_bytes());
    if changed && loaded(&spec.target) {
        run("/bin/launchctl", &["bootout", &spec.target])?;
        wait_for_root_release(&supervisor.data_root, bootout_deadline())?;
    }
    if changed {
        write_plist(&path, &spec.plist)?;
    }
    if !loaded(&spec.target) {
        supervisor.require_open()?;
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
    let _registration = supervisor
        .registration
        .lock()
        .map_err(|_| engine_unavailable())?;
    supervisor.require_open()?;
    let spec = configured(supervisor)?;
    if loaded(&spec.target) {
        run("/bin/launchctl", &["bootout", &spec.target])?;
        wait_for_root_release(&supervisor.data_root, bootout_deadline())?;
    }
    ensure_registered(supervisor)
}

pub(super) fn unload_for_quit(
    supervisor: &DaemonSupervisor,
    deadline: Instant,
) -> Result<(), ServiceError> {
    // Serialize with the exact check-to-bootstrap window. The connection loop
    // uses a different lock and must not hold up unloading a booting service.
    let _registration = loop {
        match supervisor.registration.try_lock() {
            Ok(guard) => break guard,
            Err(TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(RETIRE_POLL)
            }
            Err(_) => return Err(engine_unavailable()),
        }
    };
    let target = spec::target_for(&supervisor.data_root, unsafe { libc::geteuid() });
    let stopped = launch_status(
        "/bin/launchctl",
        &["bootout", &target],
        command_deadline(deadline),
    )?;
    if !stopped.success()
        && launch_status(
            "/bin/launchctl",
            &["print", &target],
            command_deadline(deadline),
        )?
        .success()
    {
        return Err(engine_unavailable());
    }
    // launchd loads files under LaunchAgents on a later login. Removing this
    // generated entry keeps the OSS engine off until the app opens again.
    let label = spec::label_for(&supervisor.data_root);
    let removed = remove_plist(&plist_path(&supervisor.home_root, &label));
    wait_for_root_release(&supervisor.data_root, deadline)?;
    removed
}

fn wait_for_root_release(root: &Path, deadline: Instant) -> Result<(), ServiceError> {
    use exec_daemon::lock::{DataRootLock, DataRootLockError};

    let lock_path = root.join("execd.lock");
    loop {
        if !lock_path.try_exists().map_err(|_| engine_unavailable())? {
            return Ok(());
        }
        match DataRootLock::acquire(root) {
            Ok(_lock) => return Ok(()),
            Err(DataRootLockError::AlreadyOwned) if Instant::now() < deadline => {
                std::thread::sleep(RETIRE_POLL)
            }
            Err(_) => return Err(engine_unavailable()),
        }
    }
}

fn configured(supervisor: &DaemonSupervisor) -> Result<LaunchSpec, ServiceError> {
    let binary = daemon_binary()?;
    // Service registration is only valid for a signed packaged executable.
    let bundle = binary
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent);
    if bundle.is_none_or(|path| path.extension().is_none_or(|extension| extension != "app")) {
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
        crate::oss::is_oss_mode(),
    ))
}

fn plist_path(home: &Path, label: &str) -> PathBuf {
    home.join("Library/LaunchAgents")
        .join(format!("{label}.plist"))
}

fn remove_plist(path: &Path) -> Result<(), ServiceError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(engine_unavailable()),
    }
}
fn loaded(target: &str) -> bool {
    run("/bin/launchctl", &["print", target]).is_ok()
}

fn run(program: &str, args: &[&str]) -> Result<(), ServiceError> {
    launch_status(program, args, Instant::now() + COMMAND_WAIT)?
        .success()
        .then_some(())
        .ok_or_else(engine_unavailable)
}

fn command_deadline(deadline: Instant) -> Instant {
    deadline.min(Instant::now() + COMMAND_WAIT)
}

fn bootout_deadline() -> Instant {
    let wait = if crate::oss::is_oss_mode() { 50 } else { 15 };
    Instant::now() + Duration::from_secs(wait)
}

fn launch_status(
    program: &str,
    args: &[&str],
    deadline: Instant,
) -> Result<ExitStatus, ServiceError> {
    if Instant::now() >= deadline {
        return Err(engine_unavailable());
    }
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| engine_unavailable())?;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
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
