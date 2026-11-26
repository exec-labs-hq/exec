//! Checked Studio folders. Canvas content lives in `canvases/` and Editor content in `editor/`.
//! Their wiring lives in `.exec/design/` and `.exec/editor/` respectively.
use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::{authority::Grant, file_io, folder_names, host::errors, manifest};
mod readonly;

mod editor;
mod roots;
pub(crate) use editor::{editor_project, has_video_timeline, migrate_editor};
pub(crate) use roots::Root;

pub(crate) fn title(value: &str) -> Result<&str, ServiceError> {
    folder_names::trimmed_title(value).ok_or_else(errors::invalid)
}

pub(crate) fn slug(value: &str) -> Result<&str, ServiceError> {
    folder_names::is_slug(value)
        .then_some(value)
        .ok_or_else(errors::invalid)
}

/// The folder the person sees for the canvas `slug` in `root`, such as `canvases/landing-page`.
pub(crate) fn dir_label(root: Root, slug: &str) -> String {
    format!("{}/{slug}", root.label())
}

/// The folder holding `root`'s `canvases/` and `.exec/`, without touching the disk. Only a worktree
/// allocated by Exec (`<exec>/worktrees/<repository>/<thread>`, or a personal chat's managed folder) has a
/// drafts folder.
fn base(grant: &Grant, root: Root) -> Result<PathBuf, ServiceError> {
    if root.is_draft() {
        exec_domain::paths::drafts_path_for_worktree(&grant.worktree)
            .or_else(|| exec_domain::paths::drafts_path_for_task_scope(&grant.worktree))
            .ok_or_else(errors::unavailable)
    } else {
        Ok(grant.worktree.clone())
    }
}

/// Where `root`'s canvas content is, without touching the disk.
pub(crate) fn location(grant: &Grant, root: Root) -> Result<PathBuf, ServiceError> {
    Ok(base(grant, root)?.join(root.content()))
}

/// Where `root`'s wiring folder for the canvas `folder` is, without touching the disk.
fn wiring_location(grant: &Grant, root: Root, folder: &str) -> Result<PathBuf, ServiceError> {
    Ok(base(grant, root)?
        .join(".exec")
        .join(root.wiring())
        .join(slug(folder)?))
}

pub(crate) fn root(grant: &Grant, root: Root, create: bool) -> Result<PathBuf, ServiceError> {
    if root.is_draft() {
        exec_domain::fs::ensure_registered_path(&grant.worktree, &grant.roots)
            .map_err(|_| errors::unavailable())?;
        file_io::directory(&location(grant, root)?, create)
    } else {
        checked(grant, &[root.content()], create)
    }
}

/// The checked wiring folder for the canvas `folder` in `root`, created when missing. It is named by
/// slug, so it may hold an earlier canvas's files; the host reads only files carrying this canvas's id.
pub(crate) fn wiring(grant: &Grant, root: Root, folder: &str) -> Result<PathBuf, ServiceError> {
    slug(folder)?;
    if grant.read_only {
        return readonly::scratch(grant, &["wiring", root.label(), folder]);
    }
    if root.is_draft() {
        exec_domain::fs::ensure_registered_path(&grant.worktree, &grant.roots)
            .map_err(|_| errors::unavailable())?;
        file_io::directory(&wiring_location(grant, root, folder)?, true)
    } else {
        let directory = checked(grant, &[".exec", root.wiring(), folder], true)?;
        // Validate the whole folder chain before changing the worktree's ignore file.
        ignore_local_wiring(grant, root)?;
        Ok(directory)
    }
}

/// Checks the parent and ignore rule without creating an otherwise absent canvas wiring folder.
#[cfg(test)]
pub(crate) fn saved_wiring_destination(
    grant: &Grant,
    folder: &str,
) -> Result<PathBuf, ServiceError> {
    wiring_destination(grant, Root::Saved, folder)
}

fn wiring_destination(grant: &Grant, root: Root, folder: &str) -> Result<PathBuf, ServiceError> {
    let folder = slug(folder)?;
    if root.is_draft() {
        let path = wiring_location(grant, root, folder)?;
        file_io::directory(path.parent().ok_or_else(errors::invalid)?, true)?;
        Ok(path)
    } else {
        Ok(saved_wiring_root(grant, root)?.join(folder))
    }
}

fn saved_wiring_root(grant: &Grant, root: Root) -> Result<PathBuf, ServiceError> {
    let parent = checked(grant, &[".exec", root.wiring()], true)?;
    ignore_local_wiring(grant, root)?;
    Ok(parent)
}

pub(super) fn motion_import_stages(grant: &Grant) -> Result<PathBuf, ServiceError> {
    let parent = saved_wiring_root(grant, Root::EditorSaved)?;
    file_io::directory(&parent.join(".motion-import"), true)
}

fn ignore_local_wiring(grant: &Grant, root: Root) -> Result<(), ServiceError> {
    let folder = root.wiring();
    for rule in [format!("{folder}/*/local/"), format!("{folder}/.*/")] {
        exec_domain::exec::ensure_ignore_rule(&grant.worktree, &rule)
            .map_err(|_| errors::unavailable())?;
    }
    Ok(())
}

/// Fresh operation wiring uses a hidden name that can never collide with a canvas slug.
pub(crate) fn wiring_stage(grant: &Grant, token: &str) -> Result<PathBuf, ServiceError> {
    wiring_stage_in(grant, Root::Saved, token)
}

pub(crate) fn wiring_stage_in(
    grant: &Grant,
    saved_root: Root,
    token: &str,
) -> Result<PathBuf, ServiceError> {
    let parent = saved_wiring_root(grant, saved_root)?;
    let path = parent.join(format!(".studio-duplicate-{token}"));
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&path).map_err(|_| errors::unavailable())?;
    file_io::directory(&path, false)
}

pub(crate) fn project(
    grant: &Grant,
    root_kind: Root,
    folder: &str,
) -> Result<PathBuf, ServiceError> {
    slug(folder)?;
    let root_path = root(grant, root_kind, false).map_err(|error| {
        if location(grant, root_kind).is_ok_and(|expected| missing(&expected)) {
            project_missing()
        } else {
            error
        }
    })?;
    let path = root_path.join(folder);
    if missing(&path) || missing(&path.join(manifest::FILE)) {
        return Err(project_missing());
    }
    let directory = file_io::directory(&path, false)?;
    file_io::relative(&directory, Path::new(manifest::FILE))?;
    Ok(directory)
}

/// The worktree's private folder for image bytes in transit to the host, shared by its canvases.
pub(crate) fn blobs(grant: &Grant) -> Result<PathBuf, ServiceError> {
    if grant.read_only {
        return readonly::scratch(grant, &["blobs"]);
    }
    exec_domain::exec::ensure_ignore_rule(&grant.worktree, ".cache/")
        .map_err(|_| errors::unavailable())?;
    checked(grant, &[".exec", ".cache", "studio", "tmp"], true)
}

/// The folder names a title can take, in order: the title's slug, then `-2`, `-3` and so on, each within
/// the 64 character bound. At most 100,000 are offered.
fn candidate_names(canvas_title: &str) -> Result<impl Iterator<Item = String>, ServiceError> {
    let mut base = String::new();
    for character in title(canvas_title)?.chars() {
        if character.is_ascii_alphanumeric() {
            base.push(character.to_ascii_lowercase());
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
    }
    base.truncate(64);
    base = base.trim_matches('-').to_owned();
    if base.is_empty() {
        base = "canvas".to_owned();
    }
    Ok((1..=100_000).map(move |index| {
        let suffix = if index == 1 {
            String::new()
        } else {
            format!("-{index}")
        };
        let prefix = &base[..base.len().min(64 - suffix.len())];
        format!("{}{suffix}", prefix.trim_end_matches('-'))
    }))
}

pub(crate) fn create_folder(
    grant: &Grant,
    root_kind: Root,
    canvas_title: &str,
) -> Result<(PathBuf, String), ServiceError> {
    let root_path = root(grant, root_kind, true)?;
    for candidate in candidate_names(canvas_title)? {
        if !name_available(grant, root_kind, &candidate)? {
            continue;
        }
        let path = root_path.join(&candidate);
        match std::fs::create_dir(&path) {
            Ok(()) => {
                file_io::directory(&path, false)?;
                return Ok((path, candidate));
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(errors::unavailable()),
        }
    }
    Err(errors::busy())
}

/// Reserve old folder names until a legacy video has had a chance to move.
pub(crate) fn name_available(
    grant: &Grant,
    destination: Root,
    candidate: &str,
) -> Result<bool, ServiceError> {
    if !destination.is_editor() {
        return Ok(true);
    }
    match location(grant, destination.canvas())?
        .join(candidate)
        .symlink_metadata()
    {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(errors::unavailable()),
    }
}

fn checked(grant: &Grant, segments: &[&str], create: bool) -> Result<PathBuf, ServiceError> {
    exec_domain::fs::ensure_registered_path(&grant.worktree, &grant.roots)
        .map_err(|_| errors::unavailable())?;
    let path = exec_domain::exec::resolve_exec_directory(
        &grant.worktree,
        segments,
        create,
        "Canvas files must stay inside the worktree",
    )
    .map_err(|_| errors::invalid())?;
    file_io::directory(&path, false)
}

fn missing(path: &Path) -> bool {
    path.symlink_metadata()
        .is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound)
}
pub(crate) fn project_missing() -> ServiceError {
    ServiceError::new(
        "studio_project_missing",
        "This canvas is no longer in the worktree.",
        false,
    )
}

mod drafts;
#[cfg(test)]
pub(crate) use drafts::publish_draft;
pub(crate) use drafts::{discard_draft, find_draft, publish_draft_at, require_empty_canvas};
mod wiring;
pub(crate) use wiring::{move_wiring, open_directory};

#[cfg(test)]
#[path = "files/drafts_tests.rs"]
mod drafts_tests;
#[cfg(test)]
#[path = "files/personal_drafts_tests.rs"]
mod personal_drafts_tests;
#[cfg(test)]
#[path = "files/tests.rs"]
mod tests;
#[cfg(test)]
#[path = "files/wiring_tests.rs"]
mod wiring_tests;

#[cfg(test)]
#[path = "files/canvas_empty_draft_tests.rs"]
mod canvas_empty_draft_tests;
