//! Derived result resource descriptors for personal receipts. Nothing here is stored, and no
//! descriptor carries a path: `resourceId` is only a key to look up under the owned Task.
use super::personal_manifests;
use crate::store::orchestration::{PersonalResource, PersonalResourceKind, PersonalResourceState};
use sha2::{Digest, Sha256};
use std::path::{Component, Path};
use std::time::{Duration, Instant};

pub(super) const TITLE_MAX_CHARS: usize = 80;
const UNAVAILABLE_FILE: &str = "Unavailable file";

/// What a descriptor id resolves to inside the owned Task folder. Never sent to the renderer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PersonalResourceTarget {
    File {
        relative: String,
    },
    Artifact {
        slug: String,
        draft: bool,
    },
    Canvas {
        slug: String,
        draft: bool,
    },
    Editor {
        slug: String,
        draft: bool,
        in_canvases: bool,
    },
}

impl PersonalResourceTarget {
    pub(super) fn surface(&self) -> Option<&'static str> {
        matches!(self, Self::Editor { .. }).then_some("editor")
    }

    /// The Task-relative folder a manifest resource owns; a declared file inside it is the
    /// worker's own locator for that resource.
    pub(super) fn owned_directory(&self) -> Option<String> {
        match self {
            Self::File { .. } => None,
            Self::Artifact { slug, draft: false } => Some(format!("artifacts/{slug}/")),
            Self::Artifact { slug, draft: true } => {
                Some(format!(".exec/.drafts/artifacts/{slug}/"))
            }
            Self::Canvas { slug, draft: false } => Some(format!("canvases/{slug}/")),
            Self::Editor {
                slug,
                draft: false,
                in_canvases,
            } => {
                let root = if *in_canvases { "canvases" } else { "editor" };
                Some(format!("{root}/{slug}/"))
            }
            // Studio drafts live beside the managed folder and cannot be declared by file path.
            Self::Canvas { draft: true, .. } | Self::Editor { draft: true, .. } => None,
        }
    }
}

/// The exact claim a later Open makes: nothing the renderer supplies beyond these ids.
#[derive(Debug, Clone, Copy)]
pub struct PersonalResourceLookup<'a> {
    pub worker_id: &'a str,
    pub generation: i64,
    pub report_revision: i64,
    pub resource_id: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonalResourceCandidate {
    pub descriptor: PersonalResource,
    pub target: PersonalResourceTarget,
}

#[derive(Default)]
pub(super) struct DeclaredFiles {
    pub candidates: Vec<PersonalResourceCandidate>,
    pub resolved: usize,
    pub missing: Vec<String>,
    pub out_of_time: bool,
}

pub(super) fn safe_title(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|character| !character.is_control())
        .take(TITLE_MAX_CHARS)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// A normalized relative path, or `None` for anything that is not a plain in-folder reference.
pub(super) fn normalize(reference: &str) -> Option<String> {
    let reference = reference.strip_prefix("./").unwrap_or(reference);
    if reference.is_empty()
        || reference.contains('\\')
        || reference.chars().any(char::is_control)
        || reference.chars().count() > crate::orchestration::outgoing::ARTIFACT_MAX_CHARS
    {
        return None;
    }
    let mut parts = Vec::new();
    for component in Path::new(reference).components() {
        match component {
            Component::Normal(name) => parts.push(name.to_str()?.to_string()),
            _ => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

pub(super) fn file_id(thread_id: &str, relative: &str) -> String {
    let digest = Sha256::digest(format!("exec.personal.file.v1\0{thread_id}\0{relative}"));
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("file_{}", &hex[..32])
}

pub(super) fn file_version(folder: &Path, relative: &str) -> String {
    let metadata = folder.join(relative).symlink_metadata().ok();
    let modified = metadata
        .as_ref()
        .and_then(|metadata| metadata.modified().ok())
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_millis());
    format!(
        "{modified}-{}",
        metadata.map_or(0, |metadata| metadata.len())
    )
}

pub(super) fn resolves_file(folder: &Path, relative: &str) -> bool {
    let mut path = folder.to_path_buf();
    for component in Path::new(relative).components() {
        path.push(component);
        if path
            .symlink_metadata()
            .map_or(true, |metadata| metadata.file_type().is_symlink())
        {
            return false;
        }
    }
    crate::fs::workspace_file_link_entry(folder, relative)
        .ok()
        .flatten()
        .is_some()
        && crate::fs::relative_file_is_readable(folder, Path::new(relative))
}

/// Resolves declared references (callers bound the count) with the native no-symlink rules.
/// Unresolved ones are named safely, and resolved ones are kept whatever the outcome was.
pub(super) fn declared_files(
    folder: Option<&Path>,
    thread_id: &str,
    references: &[String],
    started: Instant,
    budget: Duration,
) -> DeclaredFiles {
    let mut scan = DeclaredFiles::default();
    for reference in references {
        if started.elapsed() >= budget {
            scan.out_of_time = true;
            return scan;
        }
        let relative = normalize(reference);
        let Some(relative) = relative else {
            scan.note_missing(UNAVAILABLE_FILE);
            continue;
        };
        let name = relative.rsplit('/').next().unwrap_or(&relative).to_string();
        let Some(folder) = folder.filter(|folder| resolves_file(folder, &relative)) else {
            scan.note_missing(&safe_title(&name, UNAVAILABLE_FILE));
            continue;
        };
        scan.resolved += 1;
        let resource_id = file_id(thread_id, &relative);
        if scan
            .candidates
            .iter()
            .any(|known| known.descriptor.resource_id == resource_id)
        {
            continue;
        }
        let markdown = Path::new(&name).extension().is_some_and(|ext| {
            ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
        });
        scan.candidates.push(PersonalResourceCandidate {
            descriptor: PersonalResource {
                resource_id,
                kind: if markdown {
                    PersonalResourceKind::Document
                } else {
                    PersonalResourceKind::File
                },
                surface: None,
                title: safe_title(&name, UNAVAILABLE_FILE),
                version: file_version(folder, &relative),
                state: PersonalResourceState::Saved,
            },
            target: PersonalResourceTarget::File { relative },
        });
    }
    scan
}

impl DeclaredFiles {
    fn note_missing(&mut self, name: &str) {
        if self.missing.len() < crate::orchestration::outgoing::ARTIFACTS_MAX
            && !self.missing.iter().any(|known| known == name)
        {
            self.missing.push(name.to_string());
        }
    }
}

/// Artifact and Canvas manifests the existing native stores wrote into the folder.
pub(super) fn discovered(
    folder: &Path,
    started: Instant,
    budget: Duration,
) -> Vec<PersonalResourceCandidate> {
    let drafts = crate::paths::drafts_path_for_task_scope(folder);
    personal_manifests::discover(folder, drafts.as_deref(), started, budget, None)
}

/// Revalidate a previously opened manifest even when its row is beyond the inventory display cap.
pub(super) fn discover_by_id(
    folder: &Path,
    id: &str,
    budget: Duration,
) -> Option<PersonalResourceCandidate> {
    let drafts = crate::paths::drafts_path_for_task_scope(folder);
    personal_manifests::discover(folder, drafts.as_deref(), Instant::now(), budget, Some(id))
        .into_iter()
        .next()
}

/// Ordinary result files of the owned Task folder, from one bounded no-follow listing. Nothing
/// ties these to a worker, so `claim` stays absent. The second value says the listing was cut.
pub(super) fn task_files(
    folder: &Path,
    thread_id: &str,
    budget: Duration,
) -> (Vec<PersonalResourceCandidate>, bool) {
    let listing = crate::fs::list_task_files(folder, budget);
    let candidates = listing
        .files
        .into_iter()
        .map(|file| {
            let name = file
                .relative
                .rsplit('/')
                .next()
                .unwrap_or(&file.relative)
                .to_string();
            let markdown = Path::new(&name).extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown")
            });
            PersonalResourceCandidate {
                descriptor: PersonalResource {
                    resource_id: file_id(thread_id, &file.relative),
                    kind: if markdown {
                        PersonalResourceKind::Document
                    } else {
                        PersonalResourceKind::File
                    },
                    surface: None,
                    title: safe_title(&name, UNAVAILABLE_FILE),
                    version: format!("{}-{}", file.modified_at, file.size),
                    state: PersonalResourceState::Saved,
                },
                target: PersonalResourceTarget::File {
                    relative: file.relative,
                },
            }
        })
        .collect();
    (candidates, listing.truncated)
}
