use std::ffi::OsStr;
use std::io;
use std::path::Path;
#[cfg(unix)]
use std::path::{Component, PathBuf};
use std::time::SystemTime;

use super::{Candidate, Kind, Omissions};
use crate::fs::Directory;

const MAX_DIRECTORY_ENTRIES: usize = 1024;

fn open_directory(path: &Path) -> io::Result<Directory> {
    #[cfg(not(unix))]
    return Directory::open(path);
    #[cfg(unix)]
    {
        // A replaced ancestor cannot redirect discovery through a symlink.
        let mut pinned_path = PathBuf::from(if path.is_absolute() { "/" } else { "." });
        let mut directory = Directory::open(&pinned_path)?;
        for component in path.components() {
            let name = match component {
                Component::Normal(name) => name,
                Component::RootDir | Component::CurDir => continue,
                _ => return Err(io::ErrorKind::InvalidInput.into()),
            };
            if !directory.regular_or_directory(name)? {
                return Err(io::ErrorKind::NotADirectory.into());
            }
            let child = directory.child(name)?;
            if !child.metadata()?.is_dir() {
                return Err(io::ErrorKind::NotADirectory.into());
            }
            pinned_path.push(name);
            directory = Directory::from_child(child, pinned_path.clone());
        }
        Ok(directory)
    }
}

pub(super) fn scan(
    path: &Path,
    kind: Kind,
    cap: usize,
    omissions: &mut Omissions,
) -> Vec<Candidate> {
    let result = open_directory(path).and_then(|dir| {
        let entries = dir.entries()?;
        Ok((dir, entries))
    });
    let (dir, names) = match result {
        Ok(result) => result,
        Err(error) => {
            if error.kind() != io::ErrorKind::NotFound {
                omissions.unreadable_sources += 1;
            }
            return Vec::new();
        }
    };
    let mut candidates = Vec::new();
    for (index, name) in names.take(MAX_DIRECTORY_ENTRIES + 1).enumerate() {
        if index == MAX_DIRECTORY_ENTRIES {
            omissions.directory_scans_capped += 1;
            break;
        }
        let Ok(name) = name.and_then(|name| {
            name.into_string()
                .map_err(|_| io::ErrorKind::InvalidData.into())
        }) else {
            omissions.unreadable_files += 1;
            continue;
        };
        if !kind.accepts(&name) {
            continue;
        }
        if let Some(candidate) = open_candidate(&dir, name, kind) {
            candidates.push(candidate);
            if candidates.len() > cap {
                let (oldest, _) = candidates
                    .iter()
                    .enumerate()
                    .min_by(|(_, a), (_, b)| (a.modified, &a.name).cmp(&(b.modified, &b.name)))
                    .expect("there is at least one candidate");
                candidates.swap_remove(oldest);
                omissions.file_budget += 1;
            }
        } else {
            omissions.unreadable_files += 1;
        }
    }
    // Collection sorts these still-pinned candidates across all sources before reading.
    candidates
}

fn open_candidate(dir: &Directory, name: String, kind: Kind) -> Option<Candidate> {
    let leaf = OsStr::new(&name);
    if !dir.regular_or_directory(leaf).ok()? {
        return None;
    }
    let file = dir.child(leaf).ok()?;
    let metadata = file.metadata().ok()?;
    metadata.is_file().then(|| Candidate {
        file,
        name,
        modified: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
        kind,
    })
}
