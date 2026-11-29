//! Isolated X11 window launcher for `ComputerManager` on private `Xvfb` (`:99`..`:199`).

use std::fs;
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use exec_mcp_protocol::tool::{ErrorCode, ToolError};

use super::policy::{scoped_display_command, ApprovedApp};
use super::xvfb::{PrivateXvfb, HEIGHT, WIDTH};
use super::ComputerManager;
use crate::linux_media::cdp_pipe::should_disable_chromium_sandbox;
use crate::linux_media::terminate_process_group;

impl ComputerManager {
    pub(super) fn launch_x11_app(
        &self,
        xvfb: &mut PrivateXvfb,
        approved: ApprovedApp,
    ) -> Result<(), ToolError> {
        let daemon_home = std::env::var_os("HOME").map(PathBuf::from);
        let (profile, xauth_for_app) = prepare_app_profile(
            &approved,
            xvfb.home.path(),
            &xvfb.xauthority,
            daemon_home.as_deref(),
        )
        .map_err(|error| {
            tracing::warn!(target: "remote-computer", kind = ?error.kind(), "private application profile unavailable");
            ToolError::new(ErrorCode::ProviderUnavailable, "Could not prepare Computer use.")
        })?;
        let mut cmd = scoped_display_command(
            &approved.executable,
            &xvfb.display,
            &xauth_for_app,
            profile.path(),
        );
        if approved.chromium {
            let pad = "data:text/html,<!doctype html><html><body style='margin:0;background:%230f172a;color:%23f8fafc;font-family:sans-serif;padding:48px'><h1>Exec Private Xvfb Pad</h1><input id='pad' autofocus style='width:640px;font-size:28px;padding:12px;border-radius:8px;border:2px solid %2338bdf8;background:%231e293b;color:%23ffffff' placeholder='Ready'/></body></html>";
            cmd.args([
                &format!(
                    "--user-data-dir={}",
                    profile.path().join("chromium").display()
                ),
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-gpu",
                "--disable-dev-shm-usage",
                &format!("--window-size={WIDTH},{HEIGHT}"),
                "--window-position=0,0",
            ]);
            if should_disable_chromium_sandbox() {
                cmd.arg("--no-sandbox");
            }
            cmd.arg(pad);
        }
        if let Some((mut child, pid)) = xvfb.app_child.take() {
            terminate_process_group(&mut child, pid);
        }
        xvfb._app_profile = None;
        let child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .map_err(|_| ToolError::new(ErrorCode::ToolFailed, "Failed to launch X11 window."))?;
        let pid = child.id();
        xvfb.app_child = Some((child, pid));
        xvfb._app_profile = Some(profile);
        std::thread::sleep(Duration::from_millis(if approved.chromium {
            900
        } else {
            200
        }));
        Ok(())
    }
}

fn prepare_app_profile(
    app: &ApprovedApp,
    display_home: &Path,
    display_xauthority: &Path,
    daemon_home: Option<&Path>,
) -> io::Result<(tempfile::TempDir, PathBuf)> {
    // Snap cannot read hidden runner data directories. Only its own common
    // directory is used for the private temporary profile and cookie copy.
    let snap_parent = if app.snap_chromium {
        Some(snap_profile_parent(
            daemon_home.ok_or(io::ErrorKind::NotFound)?,
        )?)
    } else {
        None
    };
    let profile = tempfile::Builder::new()
        .prefix("exec-display-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(snap_parent.as_deref().unwrap_or(display_home))?;
    let xauthority = if app.chromium {
        let target = profile.path().join("xauthority");
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&target)?;
        file.write_all(&fs::read(display_xauthority)?)?;
        target
    } else {
        display_xauthority.to_owned()
    };
    Ok((profile, xauthority))
}

fn snap_profile_parent(home: &Path) -> io::Result<PathBuf> {
    let mut dir = home.canonicalize()?;
    check_owned_directory(&dir)?;
    for part in ["snap", "chromium", "common"] {
        dir.push(part);
        match fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        check_owned_directory(&dir)?;
    }
    Ok(dir)
}

fn check_owned_directory(path: &Path) -> io::Result<()> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.is_dir()
        && metadata.uid() == unsafe { libc::geteuid() }
        && metadata.mode() & 0o022 == 0
    {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn snap_display_profile_is_private_and_removed_on_drop() {
        let home = tempfile::tempdir().unwrap();
        let display = tempfile::tempdir().unwrap();
        let display_cookie = display.path().join("xauthority");
        fs::write(&display_cookie, "fixture cookie").unwrap();
        let app = ApprovedApp {
            executable: "/snap/bin/chromium".into(),
            chromium: true,
            snap_chromium: true,
        };

        let (profile, cookie) =
            prepare_app_profile(&app, display.path(), &display_cookie, Some(home.path())).unwrap();
        let path = profile.path().to_owned();
        assert_eq!(
            path.parent().unwrap(),
            home.path()
                .canonicalize()
                .unwrap()
                .join("snap/chromium/common")
        );
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o700);
        assert_eq!(cookie.parent().unwrap(), path);
        assert_eq!(fs::metadata(&cookie).unwrap().mode() & 0o777, 0o600);
        assert_eq!(fs::read_to_string(cookie).unwrap(), "fixture cookie");
        drop(profile);
        assert!(!path.exists());
        assert!(display_cookie.exists());

        let linked_home = tempfile::tempdir().unwrap();
        symlink(home.path().join("snap"), linked_home.path().join("snap")).unwrap();
        let error = prepare_app_profile(
            &app,
            display.path(),
            &display_cookie,
            Some(linked_home.path()),
        )
        .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    }
}
