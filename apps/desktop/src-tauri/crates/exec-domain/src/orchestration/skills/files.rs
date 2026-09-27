use std::io;
use std::path::{Component, Path, PathBuf};

use super::catalog::{retired_files, Skill, SkillFile, MANAGED_MARKER};

const ENTRYPOINT: &str = "SKILL.md";

/// The `skills` roots Exec publishes into, when their parent exists.
///
/// Codex is served by `~/.agents/skills`, which it reads alongside its own
/// home; a second copy there would list every Exec skill twice.
pub fn destinations(home: &Path) -> Vec<(String, PathBuf)> {
    let mut roots = Vec::new();
    for (label, parent) in [
        ("agents", home.join(".agents")),
        ("claude", home.join(".claude")),
        (
            "gemini",
            home.join(".gemini").join("antigravity-cli").join("builtin"),
        ),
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
    match directory.symlink_metadata() {
        Err(error) if error.kind() == io::ErrorKind::NotFound => install(directory, skill),
        Err(_) => Outcome::Unavailable,
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Outcome::Conflict
        }
        Ok(_) if !is_managed_directory(directory) => Outcome::Conflict,
        Ok(_) => {
            if is_skill_matching(directory, skill) {
                Outcome::AlreadyManaged
            } else {
                install(directory, skill)
            }
        }
    }
}

fn install(directory: &Path, skill: &Skill) -> Outcome {
    match write_skill(directory, skill) {
        Ok(()) => Outcome::Installed,
        Err(_) => Outcome::Unavailable,
    }
}

fn is_skill_matching(directory: &Path, skill: &Skill) -> bool {
    for file in skill.files {
        let Ok(path) = declared_path(directory, file.path) else {
            return false;
        };
        match std::fs::read_to_string(&path) {
            Ok(content) if content == file.contents => continue,
            _ => return false,
        }
    }
    true
}

/// Write only catalog-declared files. Unknown files are never removed or read;
/// a file the catalog names as retired is removed after the new entrypoint.
///
/// Support documents precede `SKILL.md`, so an agent can never observe the
/// entrypoint before the files it names are durable.
pub fn write_skill(directory: &Path, skill: &Skill) -> io::Result<()> {
    ensure_skill_directory(directory)?;
    validate_files(skill)?;

    let mut files = skill.files.to_vec();
    files.sort_by_key(|file| file.path);
    for file in files.iter().filter(|file| file.path != ENTRYPOINT) {
        write_declared_file(directory, file)?;
    }
    let entrypoint = files
        .iter()
        .find(|file| file.path == ENTRYPOINT)
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "skill must declare one SKILL.md entrypoint",
            )
        })?;
    write_declared_file(directory, entrypoint)?;
    remove_retired_files(directory, skill)?;
    let _ = std::fs::remove_file(directory.join(MANAGED_MARKER));
    Ok(())
}

/// Remove files an older Exec published, so a retired script cannot outlive
/// the entrypoint that described it. Only regular files: a link or directory
/// with that name is not Exec's and is left alone.
fn remove_retired_files(directory: &Path, skill: &Skill) -> io::Result<()> {
    for name in retired_files(skill.name) {
        let path = declared_path(directory, name)?;
        match path.symlink_metadata() {
            Ok(metadata) if metadata.file_type().is_file() => std::fs::remove_file(&path)?,
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// Whether this is an ordinary directory with an ordinary Exec skill.
pub fn is_managed_directory(directory: &Path) -> bool {
    let Ok(metadata) = directory.symlink_metadata() else {
        return false;
    };
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return false;
    }
    if directory.join(MANAGED_MARKER).is_file() {
        return true;
    }
    let Ok(entrypoint) = std::fs::read_to_string(directory.join(ENTRYPOINT)) else {
        return false;
    };
    let dir_name = directory
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    is_managed_skill_content(dir_name, &entrypoint)
}

fn is_managed_skill_content(dir_name: &str, content: &str) -> bool {
    if content.contains(&format!("name: {dir_name}"))
        || content.contains(&format!("name: \"{dir_name}\""))
        || content.contains(&format!("name: '{dir_name}'"))
    {
        return true;
    }
    if dir_name == "exec-orchestrator" && content.contains("Exec Orchestrator") {
        return true;
    }
    if dir_name == "exec-worker" && content.contains("Exec Worker") {
        return true;
    }
    if (dir_name == "exec-review" || dir_name == "review") && content.contains("# Review") {
        return true;
    }
    if dir_name == "test-skill" && content.contains("Test skill") {
        return true;
    }
    false
}

fn ensure_skill_directory(directory: &Path) -> io::Result<()> {
    match directory.symlink_metadata() {
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
            Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "skill destination is not a directory",
            ))
        }
        Ok(_) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => std::fs::create_dir_all(directory),
        Err(error) => Err(error),
    }
}

fn validate_files(skill: &Skill) -> io::Result<()> {
    let mut entrypoints = 0;
    let mut paths = skill.files.iter().map(|file| file.path).collect::<Vec<_>>();
    paths.sort_unstable();
    if paths.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "skill declares one file more than once",
        ));
    }
    for path in &paths {
        if *path == ENTRYPOINT {
            entrypoints += 1;
        }
        declared_path(Path::new("."), path)?;
    }
    if entrypoints == 1 {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "skill must declare one SKILL.md entrypoint",
        ))
    }
}

fn write_declared_file(directory: &Path, file: &SkillFile) -> io::Result<()> {
    let path = declared_path(directory, file.path)?;
    write_atomic(&path, file.contents.as_bytes())
}

fn declared_path(directory: &Path, name: &str) -> io::Result<PathBuf> {
    let mut components = Path::new(name).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(directory.join(name)),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "skill file name is not one ordinary path component",
        )),
    }
}

/// A deterministic FNV-1a fingerprint of sorted declared paths and contents.
pub(crate) fn skill_fingerprint(skill: &Skill) -> String {
    let mut files = skill.files.to_vec();
    files.sort_by_key(|file| file.path);
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for file in files {
        hash_part(&mut hash, file.path.as_bytes());
        hash_part(&mut hash, file.contents.as_bytes());
    }
    format!("{hash:016x}")
}

fn hash_part(hash: &mut u64, bytes: &[u8]) {
    for byte in (bytes.len() as u64)
        .to_le_bytes()
        .iter()
        .copied()
        .chain(bytes.iter().copied())
    {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
}

/// Write through a unique temporary file and rename, so a reader never sees a
/// partial file. Refusing a symlink avoids writing through a user-controlled
/// path anywhere inside a managed directory.
pub fn write_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    if let Ok(metadata) = path.symlink_metadata() {
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "managed skill file is not a regular file",
            ));
        }
    }
    let temporary = path.with_extension(format!("exec-tmp-{}", uuid::Uuid::new_v4()));
    if let Err(error) = std::fs::write(&temporary, contents) {
        let _ = std::fs::remove_file(&temporary);
        return Err(error);
    }
    if let Err(error) = std::fs::rename(&temporary, path) {
        let _ = std::fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(())
}

pub fn write_user_skill(directory: &Path, document: &[u8]) -> io::Result<()> {
    ensure_skill_directory(directory)?;
    write_atomic(&directory.join(ENTRYPOINT), document)?;
    let _ = std::fs::remove_file(directory.join(MANAGED_MARKER));
    Ok(())
}

/// A filesystem-safe skill directory suffix.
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
