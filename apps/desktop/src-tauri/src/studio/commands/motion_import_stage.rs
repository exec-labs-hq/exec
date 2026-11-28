//! Private stage lifecycle, orphan recovery, and atomic publication for `studio_motion_import`.
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};
use tokio::sync::Semaphore;

use crate::studio::{
    authority,
    checked_file::{CheckedFile, DirectoryChain},
    deadline::Deadline,
    file_io, files,
    host::errors,
    manifest, no_replace,
    state::StudioState,
    video::commands::media::enqueue_audio_peaks_for_manifest,
};

const PROJECT_DIR: &str = "project";
const MAX_SLUG_ATTEMPTS: u32 = 1_000;
const ORPHAN_STAGE_MAX_AGE: Duration = Duration::from_secs(10 * 60);
const OWNER_MARKER: &str = ".lease";
const MAX_SWEEP_ENTRIES: usize = 128;

/// Retains the stage directory until the Host writer has settled, then removes it on a blocking worker.
pub(super) struct SettledStage {
    stage: Arc<OwnedStage>,
    io: Arc<Semaphore>,
}

impl SettledStage {
    pub(super) fn new(stage: OwnedStage, io: Arc<Semaphore>) -> Arc<Self> {
        Arc::new(Self {
            stage: Arc::new(stage),
            io,
        })
    }

    pub(super) fn path(&self) -> &Path {
        &self.stage.path
    }

    pub(super) fn verify(&self) -> Result<(), ServiceError> {
        self.stage.marker.verify()
    }
}

impl Drop for SettledStage {
    fn drop(&mut self) {
        let stage = self.stage.clone();
        let io = self.io.clone();
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                if let Ok(_permit) = io.acquire_owned().await {
                    let _ = tauri::async_runtime::spawn_blocking(move || stage.cleanup()).await;
                }
            });
        } else {
            stage.cleanup();
        }
    }
}

pub(super) struct OwnedStage {
    path: PathBuf,
    marker: CheckedFile,
    _lock: File,
}

impl OwnedStage {
    #[cfg(test)]
    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    fn lock(path: PathBuf) -> Option<Self> {
        let name = path.file_name()?.to_str()?;
        if name.len() != 32 || !name.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let marker = CheckedFile::open(&path, Path::new(OWNER_MARKER), 32, Some(32)).ok()?;
        let lock = marker.open_stream().ok()?;
        lock.try_lock().ok()?;
        if marker.read(32).ok()?.as_slice() != name.as_bytes() {
            return None;
        }
        Some(Self {
            path,
            marker,
            _lock: lock,
        })
    }

    fn cleanup(&self) {
        if self.marker.verify().is_ok() {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

pub(super) fn sweep_orphaned_stages(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.take(MAX_SWEEP_ENTRIES).flatten() {
        let path = entry.path();
        let Ok(meta) = path.symlink_metadata() else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let is_stale = meta
            .modified()
            .ok()
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age >= ORPHAN_STAGE_MAX_AGE);
        if is_stale {
            if let Some(stage) = OwnedStage::lock(path) {
                stage.cleanup();
            }
        }
    }
}

pub(super) fn make_stage(root: &Path) -> Result<OwnedStage, ServiceError> {
    let name = uuid::Uuid::new_v4().simple().to_string();
    let path = root.join(&name);
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(&path).map_err(|_| errors::unavailable())?;
    let ownership = DirectoryChain::capture(&path)?;
    if let Err(error) = file_io::write_exclusive(&path, Path::new(OWNER_MARKER), name.as_bytes()) {
        if ownership.verify().is_ok() {
            let _ = std::fs::remove_dir(&path);
        }
        return Err(error);
    }
    OwnedStage::lock(path).ok_or_else(errors::unavailable)
}

#[cfg(unix)]
fn verify_same_device(left: &Path, right: &Path) -> Result<(), ServiceError> {
    use std::os::unix::fs::MetadataExt;
    let l_meta = left.symlink_metadata().map_err(|_| errors::unavailable())?;
    let r_meta = right
        .symlink_metadata()
        .map_err(|_| errors::unavailable())?;
    if l_meta.dev() != r_meta.dev() {
        return Err(errors::unavailable());
    }
    Ok(())
}

#[cfg(not(unix))]
fn verify_same_device(_left: &Path, _right: &Path) -> Result<(), ServiceError> {
    Ok(())
}

/// Validates the Host's claim against the exact stage, then publishes it into a new Editor slug.
pub(super) fn publish(
    state: &StudioState,
    grant: &authority::Grant,
    stage: &SettledStage,
    reply: &Value,
    deadline: Deadline,
    record: impl Fn(&Value, PathBuf),
) -> Result<Value, ServiceError> {
    let text = |key: &str| reply.get(key).and_then(Value::as_str);
    stage.verify()?;
    let project_dir = stage.path().join(PROJECT_DIR);
    let project_id = text("projectId")
        .filter(|id| manifest::project_id(id))
        .ok_or_else(errors::unavailable)?;
    let project_dir = file_io::directory(&project_dir, false)?;
    let found = manifest::read(&project_dir)?;
    if found.id != project_id
        || !matches!(found.schema, 1 | 3)
        || !files::has_video_timeline(&found)
        || text("title") != Some(found.title.as_str())
    {
        return Err(errors::unavailable());
    }
    let root = files::root(grant, files::Root::EditorSaved, true)?;
    verify_same_device(&project_dir, &root)?;
    for slug in candidates(&found.title) {
        if !files::name_available(grant, files::Root::EditorSaved, &slug)? {
            continue;
        }
        let dest_dir = root.join(&slug);
        let value = json!({
            "kind": "project", "projectId": found.id, "slug": slug, "title": found.title,
        });
        let commit = state.auth.commit_in_epoch(grant.local_epoch, || {
            deadline.remaining(Duration::from_secs(42))?;
            state.require_epoch(grant.local_epoch)?;
            stage.verify()?;
            no_replace::publish(&project_dir, &dest_dir)?;
            record(&value, dest_dir.clone());
            Ok(())
        });
        match commit {
            Ok(()) => {
                if state.require_epoch(grant.local_epoch).is_ok() {
                    enqueue_audio_peaks_for_manifest(state, &dest_dir, &found, grant.local_epoch);
                }
                return Ok(value);
            }
            Err(error) if error.code == "name_taken" => {}
            Err(error) => return Err(error),
        }
    }
    Err(errors::busy())
}

pub(super) fn candidates(title: &str) -> impl Iterator<Item = String> {
    let mut base = String::new();
    for character in title.chars() {
        if character.is_ascii_alphanumeric() {
            base.push(character.to_ascii_lowercase());
        } else if !base.is_empty() && !base.ends_with('-') {
            base.push('-');
        }
    }
    base.truncate(64);
    let mut base = base.trim_matches('-').to_owned();
    if base.is_empty() {
        base = "motion".to_owned();
    }
    (1..=MAX_SLUG_ATTEMPTS).map(move |index| {
        let suffix = if index == 1 {
            String::new()
        } else {
            format!("-{index}")
        };
        let prefix = &base[..base.len().min(64 - suffix.len())];
        format!("{}{suffix}", prefix.trim_end_matches('-'))
    })
}
