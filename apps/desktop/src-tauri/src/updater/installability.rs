//! macOS `.app` bundle location, in-place writeability, and codesign continuity checks.

use std::path::{Path, PathBuf};

use super::InstallBlockReason;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Installability {
    pub can_install_in_place: bool,
    pub block_reason: Option<InstallBlockReason>,
    pub bundle_path: Option<PathBuf>,
}

/// Pure classifier for `.../Exec.app/Contents/MacOS/<binary>` paths.
pub(crate) fn classify_bundle_path(
    exe_path: &Path,
    parent_writable: bool,
) -> (bool, Option<InstallBlockReason>, Option<PathBuf>) {
    let Some(bundle) = find_app_bundle(exe_path) else {
        return (false, Some(InstallBlockReason::NotAppBundle), None);
    };
    if bundle.starts_with("/Volumes") {
        return (false, Some(InstallBlockReason::MountedDmg), Some(bundle));
    }
    if bundle
        .components()
        .any(|c| c.as_os_str() == "AppTranslocation")
    {
        return (false, Some(InstallBlockReason::Translocated), Some(bundle));
    }
    if !parent_writable {
        return (
            false,
            Some(InstallBlockReason::ReadOnlyLocation),
            Some(bundle),
        );
    }
    (true, None, Some(bundle))
}

pub(crate) fn detect_installability() -> Installability {
    let Some(exe_path) = std::env::current_exe().ok() else {
        return Installability {
            can_install_in_place: false,
            block_reason: Some(InstallBlockReason::NotAppBundle),
            bundle_path: None,
        };
    };
    let writable = find_app_bundle(&exe_path)
        .and_then(|b| b.parent().map(is_dir_writable))
        .unwrap_or(false);
    let (can_install_in_place, block_reason, bundle_path) =
        classify_bundle_path(&exe_path, writable);
    Installability {
        can_install_in_place,
        block_reason,
        bundle_path,
    }
}

pub(crate) const fn block_message(reason: Option<InstallBlockReason>) -> &'static str {
    match reason {
        Some(InstallBlockReason::MountedDmg) => {
            "Drag Exec to Applications and open it from there to install updates."
        }
        Some(InstallBlockReason::Translocated) => {
            "Move Exec to Applications in Finder, then reopen it to install updates."
        }
        Some(InstallBlockReason::ReadOnlyLocation) => {
            "Exec does not have permission to update itself in its current folder. Move Exec to Applications and try again."
        }
        _ => "Exec can update itself only when running from an installed app.",
    }
}

fn find_app_bundle(exe_path: &Path) -> Option<PathBuf> {
    for anc in exe_path.ancestors().skip(1) {
        if anc.file_name().and_then(|n| n.to_str()) != Some("MacOS") {
            continue;
        }
        let contents = anc.parent()?;
        if contents.file_name().and_then(|n| n.to_str()) != Some("Contents") {
            continue;
        }
        let bundle = contents.parent()?;
        let is_app = bundle
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("app"));
        if is_app && bundle.parent().is_some_and(|p| !p.as_os_str().is_empty()) {
            return Some(bundle.to_path_buf());
        }
    }
    None
}

#[cfg(unix)]
fn is_dir_writable(dir: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    std::ffi::CString::new(dir.as_os_str().as_bytes())
        .is_ok_and(|cstr| unsafe { libc::access(cstr.as_ptr(), libc::W_OK) == 0 })
}

#[cfg(not(unix))]
fn is_dir_writable(_dir: &Path) -> bool {
    false
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CodesignIdentity {
    pub identifier: Option<String>,
    pub team_identifier: Option<String>,
}

pub(crate) fn parse_codesign_display(output: &str) -> CodesignIdentity {
    let mut id = CodesignIdentity::default();
    for line in output.lines() {
        if let Some(v) = line.strip_prefix("Identifier=").map(str::trim) {
            if !v.is_empty() {
                id.identifier = Some(v.to_owned());
            }
        } else if let Some(v) = line.strip_prefix("TeamIdentifier=").map(str::trim) {
            if !v.is_empty() && v != "not set" {
                id.team_identifier = Some(v.to_owned());
            }
        }
    }
    id
}

pub(crate) fn verify_codesign_continuity(
    current: Option<&CodesignIdentity>,
    staged: &CodesignIdentity,
) -> Result<(), &'static str> {
    let cur = current.ok_or("current_inspect_failed")?;
    let cid = cur
        .identifier
        .as_deref()
        .ok_or("current_missing_identifier")?;
    let sid = staged
        .identifier
        .as_deref()
        .ok_or("missing_bundle_identifier")?;
    if sid != cid {
        return Err("bundle_identifier_mismatch");
    }
    if let Some(team) = cur.team_identifier.as_deref() {
        if staged.team_identifier.as_deref() != Some(team) {
            return Err("team_identifier_mismatch");
        }
    }
    Ok(())
}

/// Ensures an OSS build never installs a Commercial update archive or vice versa.
pub(crate) fn verify_edition_continuity(
    staged_app: &Path,
    current_is_oss: bool,
) -> Result<(), &'static str> {
    let staged_is_oss = staged_app
        .join("Contents")
        .join("Resources")
        .join("oss-runtime")
        .is_dir();
    if staged_is_oss != current_is_oss {
        return Err("edition_mismatch");
    }
    Ok(())
}

#[cfg(test)]
mod edition_tests {
    use super::{verify_codesign_continuity, verify_edition_continuity, CodesignIdentity};

    #[test]
    fn codesign_continuity_fails_closed_on_missing_current_or_sub_identifier() {
        let curr = CodesignIdentity {
            identifier: Some("com.exec.app".into()),
            team_identifier: Some("TEAM123456".into()),
        };
        assert_eq!(
            verify_codesign_continuity(None, &curr),
            Err("current_inspect_failed")
        );
        let sub_id = CodesignIdentity {
            identifier: Some("com.exec.app.qa".into()),
            team_identifier: Some("TEAM123456".into()),
        };
        assert_eq!(
            verify_codesign_continuity(Some(&curr), &sub_id),
            Err("bundle_identifier_mismatch")
        );
    }

    #[test]
    fn edition_continuity_blocks_cross_edition_updates() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("Exec.app");
        std::fs::create_dir_all(app.join("Contents/Resources")).unwrap();
        assert!(verify_edition_continuity(&app, false).is_ok());
        assert_eq!(
            verify_edition_continuity(&app, true),
            Err("edition_mismatch")
        );
        std::fs::create_dir_all(app.join("Contents/Resources/oss-runtime")).unwrap();
        assert!(verify_edition_continuity(&app, true).is_ok());
        assert_eq!(
            verify_edition_continuity(&app, false),
            Err("edition_mismatch")
        );
    }
}
