//! System-installed applications and a minimal environment for a private display.

use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use exec_mcp_protocol::tool::{ErrorCode, ToolError};

const CHROMIUM: &[&str] = &[
    "/usr/bin/chromium",
    "/snap/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
];

pub(super) struct ApprovedApp {
    pub executable: PathBuf,
    pub chromium: bool,
    pub snap_chromium: bool,
}

pub(super) fn resolve_application(app: &str) -> Result<ApprovedApp, ToolError> {
    resolve_with(app, |candidate| {
        let target = candidate.canonicalize().ok()?;
        let metadata = target.metadata().ok()?;
        (metadata.is_file()
            && metadata.uid() == 0
            && metadata.mode() & 0o111 != 0
            && metadata.mode() & 0o022 == 0)
            .then_some(target)
    })
}

fn resolve_with(
    app: &str,
    resolve: impl Fn(&Path) -> Option<PathBuf>,
) -> Result<ApprovedApp, ToolError> {
    let (paths, targets, chromium): (&[&str], &[&str], bool) = match app {
        "browser" | "chromium" | "chromium-browser" | "google-chrome" | "google-chrome-stable" => (
            CHROMIUM,
            &[
                "/usr/lib/chromium/chromium",
                "/opt/google/chrome/google-chrome",
            ],
            true,
        ),
        "firefox" => (
            &["/usr/bin/firefox"],
            &[
                "/usr/lib/firefox/firefox",
                "/usr/lib/firefox-esr/firefox-esr",
            ],
            false,
        ),
        "gedit" => (&["/usr/bin/gedit"], &[], false),
        "xeyes" => (&["/usr/bin/xeyes"], &[], false),
        _ => {
            return Err(ToolError::new(
                ErrorCode::NotAllowed,
                "That application cannot be opened with Computer use.",
            ))
        }
    };
    for entry in paths {
        let candidate = Path::new(entry);
        let Some(target) = resolve(candidate) else {
            continue;
        };
        // Snap's fixed launcher dispatches on argv[0]; retain its approved entry point.
        let snap = *entry == "/snap/bin/chromium"
            && (target == Path::new("/usr/bin/snap")
                || target == Path::new("/usr/lib/snapd/snapd"));
        if candidate == target || targets.iter().any(|path| target == Path::new(path)) || snap {
            return Ok(ApprovedApp {
                executable: candidate.to_owned(),
                chromium,
                snap_chromium: snap,
            });
        }
    }
    Err(ToolError::new(
        ErrorCode::NotFound,
        "That application is not installed on this host.",
    ))
}

pub(super) fn scoped_display_command(
    bin: &Path,
    display: &str,
    xauthority: &Path,
    home: &Path,
) -> Command {
    let mut command = Command::new(bin);
    command
        .env_clear()
        .env("DISPLAY", display)
        .env("XAUTHORITY", xauthority)
        .env("HOME", home)
        .env("PATH", "/usr/bin:/bin")
        .env("LANG", "C.UTF-8")
        .current_dir(home);
    command
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    #[test]
    fn application_resolution_accepts_only_approved_paths_and_targets() {
        let installed = |candidate: &Path| Some(candidate.to_owned());
        assert!(resolve_with("unlisted-app", installed).is_err());
        let normal = resolve_with("xeyes", installed).unwrap();
        assert_eq!(normal.executable, Path::new("/usr/bin/xeyes"));
        assert!(!normal.chromium);
        assert!(resolve_with("xeyes", |_| Some(PathBuf::from("/private/alternate"))).is_err());

        let snap = resolve_with("chromium", |path| {
            (path == Path::new("/snap/bin/chromium")).then(|| PathBuf::from("/usr/bin/snap"))
        })
        .unwrap();
        assert_eq!(snap.executable, Path::new("/snap/bin/chromium"));
        assert!(snap.chromium);
    }

    #[test]
    fn chromium_prefers_verified_snap_launcher_to_the_ubuntu_wrapper() {
        for snap_target in ["/usr/bin/snap", "/usr/lib/snapd/snapd"] {
            let app = resolve_with("chromium", |path| match path.to_str()? {
                "/usr/bin/chromium-browser" => Some(path.to_owned()),
                "/snap/bin/chromium" => Some(PathBuf::from(snap_target)),
                _ => None,
            })
            .unwrap();
            assert_eq!(
                app.executable,
                Path::new("/snap/bin/chromium"),
                "{snap_target}"
            );
            assert!(app.snap_chromium);
        }
    }

    #[test]
    fn display_command_supplies_only_a_scoped_environment() {
        let home = Path::new("/private/display");
        let command =
            scoped_display_command(Path::new("/usr/bin/xeyes"), ":99", &home.join("auth"), home);
        let mut env: Vec<_> = command.get_envs().collect();
        env.sort_unstable_by_key(|(key, _)| *key);
        assert_eq!(
            env,
            [
                (OsStr::new("DISPLAY"), Some(OsStr::new(":99"))),
                (OsStr::new("HOME"), Some(home.as_os_str())),
                (OsStr::new("LANG"), Some(OsStr::new("C.UTF-8"))),
                (OsStr::new("PATH"), Some(OsStr::new("/usr/bin:/bin"))),
                (
                    OsStr::new("XAUTHORITY"),
                    Some(OsStr::new("/private/display/auth"))
                ),
            ]
        );
        assert_eq!(command.get_current_dir(), Some(home));
    }
}
