use std::io;
use std::path::{Path, PathBuf};

use crate::store::Store;

use super::catalog::{
    computer_use_skill, planning_skill, review_skill, skills, worker_skill, MANAGED_MARKER,
};
use super::files::{
    destinations, is_managed_directory, publish_one, sanitize_slug, skill_fingerprint,
    write_atomic, write_skill, write_user_skill, Outcome,
};

const WITHDRAWN_BUILTIN_SKILLS: &[&str] = &["exec-mcp-tools"];

/// Destinations an older Exec published into, as `(label, home-relative parent)`.
const WITHDRAWN_DESTINATIONS: &[(&str, &str)] = &[("codex", ".codex")];

/// Publish every skill into every eligible destination, recording what happened.
///
/// Idempotent: a directory Exec already manages is left untouched on a later
/// launch, so this is safe to call on every startup. It returns nothing the
/// caller must act on; the Skills and Roles page reads the recorded state.
pub fn publish_first_use(store: &Store, home: &Path, now_ms: i64) {
    let existing_installations = store.skill_installations().unwrap_or_default();
    withdraw_retired_destinations(store, &existing_installations, home);

    for (label, root) in destinations(home) {
        withdraw_retired_skills(store, &existing_installations, &label, &root);
        for skill in skills() {
            let directory = root.join(skill.name);
            let fingerprint = skill_fingerprint(&skill);
            let recorded_entry = existing_installations.iter().find(|entry| {
                entry.destination == label
                    && entry.skill_name == skill.name
                    && entry.state == "installed"
            });

            if let Some(entry) = recorded_entry {
                if directory.is_dir() {
                    if entry.conflict_detail.as_deref() == Some(&fingerprint) {
                        continue;
                    }
                    let outcome = match write_skill(&directory, &skill) {
                        Ok(()) => Outcome::Installed,
                        Err(_) => Outcome::Unavailable,
                    };
                    let (state, detail) = match outcome {
                        Outcome::Installed => ("installed", Some(fingerprint.as_str())),
                        _ => ("unavailable", Some("The file could not be written.")),
                    };
                    let _ =
                        store.record_skill_installation(&label, skill.name, state, detail, now_ms);
                    continue;
                }
            }

            let outcome = publish_one(&directory, &skill);
            let (state, detail) = match outcome {
                Outcome::Installed | Outcome::AlreadyManaged => {
                    ("installed", Some(fingerprint.as_str()))
                }
                Outcome::Conflict => (
                    "conflict",
                    Some("A skill with this name already exists here."),
                ),
                Outcome::Unavailable => ("unavailable", Some("The file could not be written.")),
            };
            let _ = store.record_skill_installation(&label, skill.name, state, detail, now_ms);
        }
    }
}

/// Remove only an Exec-owned retired built-in skill.
///
/// Built-in MCP tool delivery is not supported in Exec; users configure MCP
/// tools directly in their native agent environments. Retaining a manual for tools
/// that are absent causes agents to hunt for an unavailable control path.
fn withdraw_retired_skills(
    store: &Store,
    installations: &[crate::store::orchestration::SkillInstallation],
    destination: &str,
    root: &Path,
) {
    for skill_name in WITHDRAWN_BUILTIN_SKILLS {
        let directory = root.join(skill_name);
        let was_installed_by_exec = installations.iter().any(|entry| {
            entry.destination == destination
                && entry.skill_name == *skill_name
                && entry.state == "installed"
        });
        if was_installed_by_exec
            && is_managed_directory(&directory)
            && std::fs::remove_dir_all(&directory).is_err()
        {
            continue;
        }
        if was_installed_by_exec && !directory.exists() {
            let _ = store.remove_skill_installation(destination, skill_name);
        }
    }
}

/// Remove the copies Exec left in a destination it no longer publishes to.
///
/// Only a directory Exec recorded as installed and still owns is removed; a
/// person's own directory is kept. The record is dropped either way, except
/// when removal fails, so a later launch retries it.
fn withdraw_retired_destinations(
    store: &Store,
    installations: &[crate::store::orchestration::SkillInstallation],
    home: &Path,
) {
    for (label, parent) in WITHDRAWN_DESTINATIONS {
        let root = home.join(parent).join("skills");
        for entry in installations
            .iter()
            .filter(|entry| entry.destination == *label)
        {
            let name = Path::new(&entry.skill_name);
            if name.components().count() != 1 || name.file_name().is_none() {
                continue;
            }
            let directory = root.join(name);
            let owned = entry.state == "installed" && is_managed_directory(&directory);
            if owned && std::fs::remove_dir_all(&directory).is_err() {
                continue;
            }
            let _ = store.remove_skill_installation(label, &entry.skill_name);
        }
    }
}

/// Publish one authored (user) skill into the compatible agent locations.
///
/// Same rules as the built-in publisher: Exec's own namespace only, a hidden
/// managed marker, atomic writes, and never over a directory Exec did not
/// create. The skill body is wrapped in minimal front matter so a compatible
/// agent can discover it, exactly like a built-in one.
pub fn publish_user_skill(
    store: &Store,
    home: &Path,
    slug: &str,
    name: &str,
    body: &str,
    now_ms: i64,
) {
    let skill_name = format!("exec-{}", sanitize_slug(slug));
    let document = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        skill_name,
        name.replace('\n', " "),
        body.trim()
    );
    for (label, root) in destinations(home) {
        let directory = root.join(&skill_name);
        let outcome = match directory.symlink_metadata() {
            Ok(_) if is_managed_directory(&directory) => {
                // Ours: refresh it, since a user skill is edited over time.
                match write_atomic(&directory.join("SKILL.md"), document.as_bytes()) {
                    Ok(()) => {
                        let _ = std::fs::remove_file(directory.join(MANAGED_MARKER));
                        Outcome::Installed
                    }
                    Err(_) => Outcome::Unavailable,
                }
            }
            Ok(_) => Outcome::Conflict,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                match write_user_skill(&directory, document.as_bytes()) {
                    Ok(()) => Outcome::Installed,
                    Err(_) => Outcome::Unavailable,
                }
            }
            Err(_) => Outcome::Unavailable,
        };
        let (state, detail) = match outcome {
            Outcome::Installed | Outcome::AlreadyManaged => ("installed", None),
            Outcome::Conflict => (
                "conflict",
                Some("A skill with this name already exists here."),
            ),
            Outcome::Unavailable => ("unavailable", Some("The file could not be written.")),
        };
        let _ = store.record_skill_installation(&label, &skill_name, state, detail, now_ms);
    }
}

/// Install Exec's Review skill into one verified user worktree.
///
/// The review is a worktree action, so the discovery files belong beside the
/// reviewed repository, not beside Exec's own source or in the person's home
/// directory. Existing user-owned directories are never replaced.
pub fn publish_review_skill(worktree: &Path) -> io::Result<()> {
    let skill = review_skill();
    let destinations = worktree_skill_destinations(worktree);
    for directory in &destinations {
        ensure_worktree_skill_parent(directory)?;
        match directory.symlink_metadata() {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "review skill conflicts",
                ));
            }
            Ok(_) if !is_managed_directory(directory) => {
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "review skill conflicts",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    for directory in destinations {
        write_skill(&directory, &skill)?;
    }
    Ok(())
}

/// Install the run-planning skill in a verified worktree before a Plan-mode
/// root starts. Unlike the worker protocol this must be available: the prompt
/// only advertises durable planning artifacts when their canonical driver was
/// published successfully.
pub fn publish_planning_skill(worktree: &Path) -> io::Result<()> {
    let directory = worktree.join(".agents/skills/exec-planning");
    ensure_worktree_skill_parent(&directory)?;
    match publish_one(&directory, &planning_skill()) {
        Outcome::Installed | Outcome::AlreadyManaged => Ok(()),
        Outcome::Conflict => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "planning skill conflicts",
        )),
        Outcome::Unavailable => Err(io::Error::other("planning skill is unavailable")),
    }
}

/// Install the canonical worker reporting skill in one worktree.
///
/// A conflict or an unsafe parent is deliberately a soft failure. The worker
/// launcher retains the inline protocol in that case, so a user-owned skill
/// can never suppress the reporting instructions or block the worker.
pub fn publish_worker_skill(worktree: &Path) -> bool {
    let _ = publish_computer_use_skill(worktree);
    let directory = worktree.join(".agents/skills/exec-worker");
    if ensure_worktree_skill_parent(&directory).is_err() {
        return false;
    }
    matches!(
        publish_one(&directory, &worker_skill()),
        Outcome::Installed | Outcome::AlreadyManaged
    )
}

/// Install the canonical computer use skill in one worktree.
pub fn publish_computer_use_skill(worktree: &Path) -> bool {
    let directory = worktree.join(".agents/skills/exec-computer-use");
    if ensure_worktree_skill_parent(&directory).is_err() {
        return false;
    }
    matches!(
        publish_one(&directory, &computer_use_skill()),
        Outcome::Installed | Outcome::AlreadyManaged
    )
}

/// Create the skill parents without traversing a user-controlled link.
///
/// The leaf writer protects its own directory, but Review is the one publisher
/// that creates paths inside a user repository. Check each parent explicitly so
/// a symlink in `.agents` or `.claude` cannot redirect a write outside it.
fn ensure_worktree_skill_parent(directory: &Path) -> io::Result<()> {
    let skills = directory.parent().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "review skill path has no parent",
        )
    })?;
    let agent_root = skills.parent().ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidInput, "review skill path has no root")
    })?;
    for path in [agent_root, skills] {
        match path.symlink_metadata() {
            Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "review skill parent is not a directory",
                ));
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => std::fs::create_dir(path)?,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn worktree_skill_destinations(worktree: &Path) -> Vec<PathBuf> {
    let mut dests = vec![
        worktree.join(".agents").join("skills").join("exec-review"),
        worktree.join(".claude").join("skills").join("exec-review"),
    ];
    let review_agents = worktree.join(".agents").join("skills").join("review");
    if review_agents.is_dir() {
        dests.push(review_agents);
    }
    let review_claude = worktree.join(".claude").join("skills").join("review");
    if review_claude.is_dir() {
        dests.push(review_claude);
    }
    dests
}

/// Repair a specific missing or damaged Exec-managed file, on explicit request.
///
/// This is the Skills and Roles "repair" action. It re-publishes only a
/// directory Exec owns or that does not exist. A conflicting user directory is
/// still refused, because repair is not permission to overwrite.
pub fn repair(store: &Store, home: &Path, now_ms: i64) {
    let existing_installations = store.skill_installations().unwrap_or_default();

    for (label, root) in destinations(home) {
        for skill in skills() {
            let directory = root.join(skill.name);
            let was_installed = existing_installations.iter().any(|entry| {
                entry.destination == label
                    && entry.skill_name == skill.name
                    && entry.state == "installed"
            });
            let outcome = match directory.symlink_metadata() {
                Ok(_) if was_installed || is_managed_directory(&directory) => {
                    match write_skill(&directory, &skill) {
                        Ok(()) => Outcome::Installed,
                        Err(_) => Outcome::Unavailable,
                    }
                }
                Ok(_) => Outcome::Conflict,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    match write_skill(&directory, &skill) {
                        Ok(()) => Outcome::Installed,
                        Err(_) => Outcome::Unavailable,
                    }
                }
                Err(_) => Outcome::Unavailable,
            };
            let fingerprint = skill_fingerprint(&skill);
            let (state, detail) = match outcome {
                Outcome::Installed | Outcome::AlreadyManaged => {
                    ("installed", Some(fingerprint.as_str()))
                }
                Outcome::Conflict => (
                    "conflict",
                    Some("A skill with this name already exists here."),
                ),
                Outcome::Unavailable => ("unavailable", Some("The file could not be written.")),
            };
            let _ = store.record_skill_installation(&label, skill.name, state, detail, now_ms);
        }
    }
}
