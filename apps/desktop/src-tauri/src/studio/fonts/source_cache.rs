//! Remembers which normalized faces each unchanged system font file produced.
//! The record is only a hint: the scan re-checks every source stamp and every face it names.
use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::{scan::MAX_FILES, sfnt};
use crate::studio::{checked_file::Stamp, file_io};

const RECORD: &str = "sources-v1.json";
const MAX_RECORD_BYTES: usize = 16 * 1024 * 1024;
const MAX_TEXT_CHARS: usize = 256;
/// Bump with the record shape or with any change to face extraction or naming.
const VERSION: u32 = 1;

/// One face of a source file. `file` is absent when the face was a duplicate style and so never normalized.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Face {
    pub(super) family: String,
    pub(super) style: String,
    pub(super) file: Option<String>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Source {
    pub(super) stamp: Stamp,
    pub(super) faces: Vec<Face>,
}

#[derive(PartialEq, Serialize, Deserialize)]
pub(super) struct SourceCache {
    version: u32,
    sources: BTreeMap<String, Source>,
}

impl Default for SourceCache {
    fn default() -> Self {
        Self {
            version: VERSION,
            sources: BTreeMap::new(),
        }
    }
}

impl SourceCache {
    /// Any unreadable, oversized, malformed or out-of-bounds record is ignored as a whole.
    pub(super) fn load(directory: &Path) -> Self {
        file_io::read(directory, Path::new(RECORD), MAX_RECORD_BYTES)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Self>(&bytes).ok())
            .filter(Self::is_bounded)
            .unwrap_or_default()
    }

    pub(super) fn get(&self, path: &Path) -> Option<&Source> {
        self.sources.get(path.to_str()?)
    }

    pub(super) fn insert(&mut self, path: &Path, source: Source) {
        if let Some(key) = path.to_str() {
            self.sources.insert(key.to_owned(), source);
        }
    }

    /// Best effort: a failed save only costs the next launch a full scan.
    pub(super) fn save(&self, directory: &Path) {
        let Ok(bytes) = serde_json::to_vec(self) else {
            return;
        };
        let temporary = format!("sources-v1.{}.tmp", uuid::Uuid::new_v4());
        if file_io::write_exclusive(directory, Path::new(&temporary), &bytes).is_err() {
            return;
        }
        if std::fs::rename(directory.join(&temporary), directory.join(RECORD)).is_err() {
            let _ = std::fs::remove_file(directory.join(&temporary));
        }
    }

    fn is_bounded(&self) -> bool {
        self.version == VERSION
            && self.sources.len() <= MAX_FILES
            && self.sources.values().all(|source| {
                source.faces.len() <= usize::try_from(sfnt::MAX_FACES).unwrap_or(0)
                    && source.faces.iter().all(|face| {
                        text(&face.family)
                            && text(&face.style)
                            && face.file.as_deref().is_none_or(face_file)
                    })
            })
    }
}

fn text(value: &str) -> bool {
    !value.is_empty() && value.chars().count() <= MAX_TEXT_CHARS
}

/// Exactly the names `cache::publish` creates: a lowercase SHA-256 and the face extension.
fn face_file(name: &str) -> bool {
    name.strip_suffix(".sfnt").is_some_and(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}
