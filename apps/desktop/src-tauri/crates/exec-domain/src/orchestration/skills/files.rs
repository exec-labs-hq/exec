use std::path::{Path, PathBuf};

use super::catalog::{Skill, MANAGED_MARKER};

/// The `skills` roots Exec publishes into, when their parent exists.
///
/// Only a destination whose parent (`~/.agents` or `~/.claude`) already exists
/// is used: creating a vendor's entire configuration tree to drop a skill into
/// it would be Exec deciding another tool is installed. A missing parent is
/// simply a destination Exec does not publish to.
pub fn destinations(home: &Path) -> Vec<(String, PathBuf)> {
    let mut roots = Vec::new();
    for (label, parent) in [
        ("agents", home.join(".agents")),
        ("claude", home.join(".claude")),
    ] {
        if parent.is_dir() {
            roots.push((label.to_string(), parent.join("skills")));
        }
    }
    roots
}

pub enum Outcome {
    Installed,
    AlreadyManaged,
    Conflict,
    Unavailable,
}

pub fn publish_one(directory: &Path, skill: &Skill) -> Outcome {
    if directory.exists() {
        // A directory Exec did not create is the person's, and is never touched.
        if !directory.join(MANAGED_MARKER).is_file() {
            return Outcome::Conflict;
        }
        // Ours. Leave it untouched unless the canonical body actually changed,
        // in which case an Exec upgrade must reach disk rather than a stale copy
        // surviving forever. The marker carries the body fingerprint, so a
        // refresh happens only on a real catalog change, not on every launch.
        return if managed_fingerprint(directory).as_deref() == Some(&body_fingerprint(skill.body)) {
            Outcome::AlreadyManaged
        } else {
            match write_skill(directory, skill) {
                Ok(()) => Outcome::Installed,
                Err(_) => Outcome::Unavailable,
            }
        };
    }
    // A symlink where the directory should be is refused rather than followed:
    // writing through it would land Exec's file wherever the link points, which
    // is exactly the escape this check exists to stop.
    if directory.symlink_metadata().is_ok() {
        return Outcome::Conflict;
    }
    match write_skill(directory, skill) {
        Ok(()) => Outcome::Installed,
        Err(_) => Outcome::Unavailable,
    }
}

pub fn write_skill(directory: &Path, skill: &Skill) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    write_atomic(&directory.join("SKILL.md"), skill.body.as_bytes())?;
    write_atomic(
        &directory.join(MANAGED_MARKER),
        managed_marker(&body_fingerprint(skill.body)).as_bytes(),
    )?;
    Ok(())
}

/// The hidden marker's body: the human note plus the fingerprint a later launch
/// compares against to decide whether this managed skill is still current.
fn managed_marker(fingerprint: &str) -> String {
    format!("Managed by Exec. Do not edit; changes are overwritten.\nfingerprint: {fingerprint}\n")
}

/// The fingerprint recorded in a managed directory's marker, if any. A marker
/// from an older Exec that predates fingerprinting returns `None`, which reads
/// as "stale" and triggers exactly the one-time refresh we want on upgrade.
fn managed_fingerprint(directory: &Path) -> Option<String> {
    let marker = std::fs::read_to_string(directory.join(MANAGED_MARKER)).ok()?;
    marker
        .lines()
        .find_map(|line| line.strip_prefix("fingerprint: "))
        .map(|value| value.trim().to_owned())
}

/// A stable, dependency-free FNV-1a 64-bit fingerprint of a skill body. It is
/// deterministic across builds and platforms so the value persisted in a marker
/// on one launch is comparable on the next.
fn body_fingerprint(body: &str) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in body.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// Write through a temporary file and rename, so a reader never sees a partial
/// file and a crash mid-write leaves the previous state rather than a truncated
/// one.
pub fn write_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, contents)?;
    std::fs::rename(&temporary, path)
}

pub fn write_user_skill(directory: &Path, document: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(directory)?;
    write_atomic(&directory.join("SKILL.md"), document)?;
    write_atomic(
        &directory.join(MANAGED_MARKER),
        b"Managed by Exec. Do not edit; changes are overwritten.\n",
    )?;
    Ok(())
}

/// A filesystem-safe skill directory suffix. The Postgres slug is already ascii
/// and hyphenated, but this is defence in depth before it becomes a path.
pub fn sanitize_slug(slug: &str) -> String {
    let cleaned: String = slug
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('-');
    if trimmed.is_empty() {
        "skill".to_string()
    } else {
        trimmed.chars().take(48).collect()
    }
}
