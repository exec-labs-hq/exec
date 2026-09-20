use std::path::Path;

use crate::store::Store;

use super::catalog::skills;
use super::files::{
    destinations, is_managed_directory, publish_one, sanitize_slug, write_atomic, write_skill,
    write_user_skill, Outcome,
};

/// Publish every skill into every eligible destination, recording what happened.
///
/// Idempotent: a directory Exec already manages is left untouched on a later
/// launch, so this is safe to call on every startup. It returns nothing the
/// caller must act on; the Skills and Roles page reads the recorded state.
pub fn publish_first_use(store: &Store, home: &Path, now_ms: i64) {
    for (label, root) in destinations(home) {
        for skill in skills() {
            let directory = root.join(skill.name);
            let outcome = publish_one(&directory, &skill);
            let (state, detail) = match outcome {
                Outcome::Installed => ("installed", None),
                Outcome::AlreadyManaged => ("installed", None),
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
                    Ok(()) => Outcome::Installed,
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

/// Repair a specific missing or damaged Exec-managed file, on explicit request.
///
/// This is the Skills and Roles "repair" action. It re-publishes only a
/// directory Exec owns or that does not exist. A conflicting user directory is
/// still refused, because repair is not permission to overwrite.
pub fn repair(store: &Store, home: &Path, now_ms: i64) {
    for (label, root) in destinations(home) {
        for skill in skills() {
            let directory = root.join(skill.name);
            let outcome = match directory.symlink_metadata() {
                Ok(_) if is_managed_directory(&directory) => {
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
            let (state, detail) = match outcome {
                Outcome::Installed | Outcome::AlreadyManaged => ("installed", None),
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
