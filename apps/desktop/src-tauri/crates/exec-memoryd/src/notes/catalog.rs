use super::{content_hash, parse, Lane, Note, NoteError, Result};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    path::PathBuf,
    time::{Duration, Instant},
};
/// Wall-clock bound on one catalog scan; a slower scan reports `complete = false` instead of running on.
pub const SCAN_BUDGET: Duration = Duration::from_secs(5);
#[derive(Debug, Clone)]
pub struct CatalogEntry {
    pub note: Note,
    pub path: PathBuf,
    pub content_hash: String,
}
#[derive(Debug, Clone)]
pub struct UnreadableNote {
    pub path: PathBuf,
    pub reason: String,
}
#[derive(Debug, Clone, Default)]
pub struct Catalog {
    pub entries: Vec<CatalogEntry>,
    pub unreadable: Vec<UnreadableNote>,
    pub complete: bool,
}
impl Catalog {
    pub fn scan(lane: &Lane) -> Result<Self> {
        Self::scan_cached(lane, &mut HashMap::new(), SCAN_BUDGET)
    }
    pub(crate) fn scan_cached(
        lane: &Lane,
        cache: &mut HashMap<PathBuf, (String, Note)>,
        budget: Duration,
    ) -> Result<Self> {
        lane.dir.revalidate()?;
        let start = Instant::now();
        let mut bytes_read = 0usize;
        let mut catalog = Self {
            complete: true,
            ..Self::default()
        };
        let names = match lane.dir.names() {
            Ok(names) => names,
            Err(NoteError::Limit) => {
                catalog.complete = false;
                return Ok(catalog);
            }
            Err(error) => return Err(error),
        };
        for name in names {
            if name == "MEMORY.md" || !name.ends_with(".md") {
                continue;
            }
            if bytes_read > 128 * 1024 * 1024 || start.elapsed() > budget {
                catalog.complete = false;
                break;
            }
            let path = lane.absolute_path(&name)?;
            match lane.dir.read(&name, super::format::MAX_NOTE_BYTES) {
                Ok(bytes) => {
                    bytes_read += bytes.len();
                    let hash = content_hash(&bytes);
                    let parsed = match cache.get(&path) {
                        Some((previous, note)) if previous == &hash => Ok(note.clone()),
                        _ => parse(&bytes, &name, lane.scope()),
                    };
                    match parsed {
                        Ok(note) => {
                            if cache.len() >= 8192 {
                                cache.clear();
                            }
                            cache.insert(path.clone(), (hash.clone(), note.clone()));
                            catalog.entries.push(CatalogEntry {
                                note,
                                path,
                                content_hash: hash,
                            });
                        }
                        Err(error) => catalog.unreadable.push(UnreadableNote {
                            path,
                            reason: error.to_string(),
                        }),
                    }
                }
                Err(error) => catalog.unreadable.push(UnreadableNote {
                    path,
                    reason: error.to_string(),
                }),
            }
        }
        let mut ids = BTreeMap::new();
        let mut duplicates = BTreeSet::new();
        for entry in &catalog.entries {
            if ids
                .insert(entry.note.id.clone(), entry.path.clone())
                .is_some()
            {
                duplicates.insert(entry.note.id.clone());
            }
        }
        catalog.entries.retain(|entry| {
            if duplicates.contains(&entry.note.id) {
                catalog.unreadable.push(UnreadableNote {
                    path: entry.path.clone(),
                    reason: "duplicate memory id".into(),
                });
                false
            } else {
                true
            }
        });
        // An unreadable file may hide an archived fingerprint: fail closed on dedupe writes.
        catalog.complete &= catalog.unreadable.is_empty();
        lane.dir.revalidate()?;
        Ok(catalog)
    }
    pub fn ranked_entries(&self) -> Vec<&CatalogEntry> {
        let mut entries = self.entries.iter().collect::<Vec<_>>();
        entries.sort_by(|a, b| {
            b.note
                .updated
                .cmp(&a.note.updated)
                .then(a.path.cmp(&b.path))
        });
        entries.truncate(2000);
        entries
    }
}
