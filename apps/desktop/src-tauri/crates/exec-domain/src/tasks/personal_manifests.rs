//! Read-only discovery of Artifact and Studio project manifests in
//! a Task folder, using the layouts the Artifact and Studio stores own. A manifest that fails the
//! stores' own shared validation is ignored, never invented.
use super::personal_resources::{
    safe_title, PersonalResourceCandidate as Candidate, PersonalResourceTarget as Target,
};
use crate::manifests::{artifact as art, canvas as cv};
use crate::store::orchestration::{
    PersonalResource, PersonalResourceKind, PersonalResourceState, PersonalResourceSurface,
};
use sha2::{Digest, Sha256};
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

const LISTED_PER_ROOT: usize = 32;
const KEPT_PER_KIND: usize = 8;

/// `drafts` is the native-owned folder holding this Task's unsaved Studio projects.
pub(super) fn discover(
    folder: &Path,
    drafts: Option<&Path>,
    started: Instant,
    budget: Duration,
    only_id: Option<&str>,
) -> Vec<Candidate> {
    let mut found: Vec<Candidate> = Vec::new();
    let roots = [(true, ".exec/.drafts/artifacts"), (false, "artifacts")];
    let mut batches = Vec::new();
    for (draft, root) in roots {
        batches.push(valid_in_root(
            folder,
            root,
            started,
            budget,
            only_id,
            |slug| artifact(folder, root, slug, draft),
        ));
    }
    // Unsaved work comes first so a draft and its saved copy keep one reachable identity.
    let studio_roots = drafts
        .filter(|base| base.symlink_metadata().is_ok_and(|meta| meta.is_dir()))
        .into_iter()
        .map(|base| (base, true))
        .chain([(folder, false)]);
    for (base, draft) in studio_roots {
        for root in ["editor", "canvases"] {
            batches.push(valid_in_root(
                base,
                root,
                started,
                budget,
                only_id,
                |slug| studio(base, root, slug, draft, started, budget),
            ));
        }
    }
    for candidate in batches.into_iter().flatten() {
        // A draft and saved copy share one identity; keep unsaved work reachable first.
        if !found
            .iter()
            .any(|known| known.descriptor.resource_id == candidate.descriptor.resource_id)
        {
            found.push(candidate);
        }
    }
    found
}

/// Scan the bounded slug list before applying the presentation limit. An id that appears
/// twice in one root is ambiguous, including beyond the first eight valid resources.
fn valid_in_root(
    folder: &Path,
    root: &str,
    started: Instant,
    budget: Duration,
    only_id: Option<&str>,
    load: impl Fn(&str) -> Option<Candidate>,
) -> Vec<Candidate> {
    let mut valid: Vec<Candidate> = Vec::new();
    let mut duplicated: Vec<String> = Vec::new();
    for slug in slugs(folder, root, started, budget) {
        if started.elapsed() >= budget {
            break;
        }
        let Some(candidate) = load(&slug) else {
            continue;
        };
        let id = &candidate.descriptor.resource_id;
        if only_id.is_some_and(|expected| id != expected) {
            continue;
        }
        if valid
            .iter()
            .any(|known| known.descriptor.resource_id == *id)
        {
            duplicated.push(id.clone());
        } else {
            valid.push(candidate);
        }
    }
    valid.retain(|known| !duplicated.contains(&known.descriptor.resource_id));
    valid.truncate(KEPT_PER_KIND);
    valid
}

fn is_slug(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// Untrusted manifest references must already be normalized plain relative paths.
fn is_plain_relative(relative: &str) -> bool {
    super::personal_resources::normalize(relative).as_deref() == Some(relative)
}

/// Every component must be a real directory or file, never a link.
fn plain_path(folder: &Path, relative: &str) -> Option<std::path::PathBuf> {
    let mut path = folder.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        let metadata = path.symlink_metadata().ok()?;
        if metadata.file_type().is_symlink() {
            return None;
        }
    }
    Some(path)
}

fn slugs(folder: &Path, root: &str, started: Instant, budget: Duration) -> Vec<String> {
    let Some(parent) = plain_path(folder, root).filter(|path| path.is_dir()) else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(parent) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for entry in entries.take(LISTED_PER_ROOT * 4) {
        if started.elapsed() >= budget {
            break;
        }
        let Ok(entry) = entry else { continue };
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        // `DirEntry::file_type` does not follow links, so a linked folder is skipped.
        if is_slug(&name) && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            names.push(name);
        }
    }
    names.sort();
    names.truncate(LISTED_PER_ROOT);
    names
}

fn read_limited(folder: &Path, relative: &str, limit: u64) -> Option<Vec<u8>> {
    if !is_plain_relative(relative) {
        return None;
    }
    // One no-follow descriptor walk; the bytes come from that same owned descriptor.
    let file = crate::fs::relative_regular_file(folder, Path::new(relative))?;
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= limit).then_some(bytes)
}

fn artifact(folder: &Path, root: &str, slug: &str, draft: bool) -> Option<Candidate> {
    let bytes = read_limited(
        folder,
        &format!("{root}/{slug}/{}", art::MANIFEST_FILE),
        art::MAX_MANIFEST_BYTES as u64,
    )?;
    let manifest: art::ArtifactManifest = serde_json::from_slice(&bytes).ok()?;
    if manifest.slug != slug || !art::manifest_is_valid(&manifest) {
        return None;
    }
    let mut version = manifest.current_version;
    if version == 0 {
        // The first write can land before the manifest is updated: the committed log is truth.
        let wiring = format!(".exec/artifacts/{slug}/{}", art::VERSIONS_FILE);
        let log = read_limited(folder, &wiring, art::MAX_VERSIONS_BYTES as u64)
            .and_then(|bytes| serde_json::from_slice::<art::ArtifactVersionsLog>(&bytes).ok())
            .filter(art::versions_log_is_valid);
        match log.and_then(|log| log.versions.last().map(|record| record.number)) {
            Some(number) => version = number,
            None if !manifest.files.is_empty() => return None,
            None => {}
        }
    }
    Some(Candidate {
        descriptor: PersonalResource {
            resource_id: manifest.id,
            kind: PersonalResourceKind::Artifact,
            surface: None,
            title: safe_title(&manifest.title, "Artifact"),
            version: format!("v{version}"),
            state: if draft {
                PersonalResourceState::Draft
            } else {
                PersonalResourceState::Saved
            },
        },
        target: Target::Artifact {
            slug: slug.to_string(),
            draft,
        },
    })
}

fn studio(
    folder: &Path,
    root: &str,
    slug: &str,
    draft: bool,
    started: Instant,
    budget: Duration,
) -> Option<Candidate> {
    let directory = format!("{root}/{slug}");
    let bytes = read_limited(
        folder,
        &format!("{directory}/{}", cv::FILE),
        cv::MANIFEST_LIMIT as u64,
    )?;
    let manifest: cv::Manifest = serde_json::from_slice(&bytes).ok()?;
    if !cv::manifest_is_valid(&manifest) {
        return None;
    }
    // The manifest has no revision counter: version the manifest bytes plus each page's size and
    // modification time so a page edit changes it. Every page must be a real readable file.
    let mut digest = Sha256::new();
    digest.update(&bytes);
    for page in &manifest.pages {
        if started.elapsed() >= budget || !is_plain_relative(&page.file) {
            return None;
        }
        let relative = format!("{directory}/{}", page.file);
        let path = plain_path(folder, &relative)?;
        let metadata = path.symlink_metadata().ok()?;
        if !metadata.is_file()
            || !crate::fs::relative_file_is_readable(folder, Path::new(&relative))
        {
            return None;
        }
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |elapsed| elapsed.as_nanos());
        digest.update(format!("{}\0{modified}\0{}", page.file, metadata.len()));
    }
    let hex: String = digest
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let in_canvases = root == "canvases";
    let editor = !in_canvases
        || manifest
            .timeline
            .as_ref()
            .is_some_and(serde_json::Value::is_object);
    Some(Candidate {
        descriptor: PersonalResource {
            resource_id: manifest.id,
            kind: PersonalResourceKind::Canvas,
            surface: editor.then_some(PersonalResourceSurface::Editor),
            title: safe_title(&manifest.title, if editor { "Video" } else { "Canvas" }),
            version: format!("m{}", &hex[..16]),
            state: if draft {
                PersonalResourceState::Draft
            } else {
                PersonalResourceState::Saved
            },
        },
        target: if editor {
            Target::Editor {
                slug: slug.to_string(),
                draft,
                in_canvases,
            }
        } else {
            Target::Canvas {
                slug: slug.to_string(),
                draft,
            }
        },
    })
}
