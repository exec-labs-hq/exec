//! Durable, account-scoped generated audio. Project media always uses its own content-addressed copy.
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use exec_domain::reliability::ServiceError;
use ring::digest::{digest, SHA256};
use serde::{Deserialize, Serialize};

use super::{
    authority::Grant,
    checked_file::DirectoryChain,
    file_io,
    host::errors,
    manifest::{self, Media, MediaKind, AUDIO_MAX_BYTES},
    media_registry, media_stream,
    media_stream::StreamMeta,
    no_replace,
    state::StudioState,
};

const PAGE_SIZE: usize = 32;
const RECORD_LIMIT: usize = 4 * 1024;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum AudioKind {
    Music,
    Voice,
    Sfx,
}

impl AudioKind {
    pub(super) fn parse(kind: &str) -> Option<Self> {
        match kind {
            "music" => Some(Self::Music),
            "voice" => Some(Self::Voice),
            "sfx" => Some(Self::Sfx),
            _ => None,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Record {
    kind: AudioKind,
    media: Media,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioEntry {
    id: String,
    kind: AudioKind,
    duration_ms: u64,
    created_at: u64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudioPage {
    items: Vec<AudioEntry>,
    next_cursor: Option<String>,
}

pub(super) fn scope(state: &StudioState, grant: &Grant) -> Result<PathBuf, ServiceError> {
    state.require_epoch(grant.local_epoch)?;
    let user = state
        .auth
        .verified_user_id()
        .ok_or_else(errors::unavailable)?;
    if grant.actor.strip_prefix("person:") != Some(user.as_str()) {
        return Err(errors::unavailable());
    }
    let root = crate::workspace_paths::visible_roots(&state.app)?.root;
    state.require_epoch(grant.local_epoch)?;
    Ok(scope_path(&root, &user))
}

fn scope_path(root: &Path, user: &str) -> PathBuf {
    // The null keeps the folder name the same as before organizations were removed, so
    // existing generated audio stays reachable.
    let principal = serde_json::json!([user, serde_json::Value::Null]).to_string();
    let key: String = digest(&SHA256, principal.as_bytes())
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    root.join("editor-media").join(key)
}

pub(super) fn valid_id(id: &str) -> bool {
    let Some((timestamp, nonce)) = id.split_once('-') else {
        return false;
    };
    timestamp.len() == 13
        && timestamp.bytes().all(|byte| byte.is_ascii_digit())
        && nonce.len() == 32
        && nonce
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn save(
    scope: &Path,
    kind: AudioKind,
    source: &Path,
    media: &Media,
    check_local: impl Fn() -> Result<(), ServiceError>,
) -> Result<(), ServiceError> {
    check_local()?;
    let parent = file_io::directory(scope.parent().ok_or_else(errors::invalid)?, true)?;
    let parent_chain = DirectoryChain::capture(&parent)?;
    let mut create = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        create.mode(0o700);
    }
    match create.create(scope) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(errors::unavailable()),
    }
    parent_chain.verify()?;
    let chain = DirectoryChain::capture(scope)?;
    let copied = copy(scope, source, media, &check_local)?;
    let records = file_io::directory(&scope.join("records"), true)?;
    let record_chain = DirectoryChain::capture(&records)?;
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| errors::unavailable())?
        .as_millis();
    let id = format!("{timestamp:013}-{}", uuid::Uuid::new_v4().simple());
    if !valid_id(&id) {
        return Err(errors::unavailable());
    }
    let temp = format!(".{id}.part");
    let bytes = serde_json::to_vec(&Record {
        kind,
        media: copied,
    })
    .map_err(|_| errors::unavailable())?;
    file_io::write_exclusive(&records, Path::new(&temp), &bytes)?;
    let result = check_local()
        .and_then(|()| record_chain.verify())
        .and_then(|()| chain.verify())
        .and_then(|()| {
            no_replace::publish(&records.join(&temp), &records.join(format!("{id}.json")))
        });
    if result.is_err() {
        let _ = fs::remove_file(records.join(temp));
    } else {
        exec_domain::fs::sync_parent_directory(&records);
    }
    result
}

pub(super) fn list(scope: &Path, cursor: Option<&str>) -> Result<AudioPage, ServiceError> {
    if cursor.is_some_and(|id| !valid_id(id)) {
        return Err(errors::invalid());
    }
    let records = scope.join("records");
    match records.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(AudioPage::default())
        }
        Err(_) => return Err(errors::unavailable()),
        Ok(_) => {}
    }
    file_io::directory(&records, false)?;
    let mut newest = BTreeSet::new();
    for path in fs::read_dir(&records).map_err(|_| errors::unavailable())? {
        let path = path.map_err(|_| errors::unavailable())?;
        let name = path.file_name();
        let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
            continue;
        };
        if valid_id(id) && cursor.is_none_or(|cursor| id < cursor) {
            newest.insert(id.to_owned());
            if newest.len() > PAGE_SIZE + 1 {
                newest.pop_first();
            }
        }
    }
    let has_more = newest.len() > PAGE_SIZE;
    let page: Vec<_> = newest.into_iter().rev().take(PAGE_SIZE).collect();
    let next_cursor = has_more.then(|| page.last().cloned()).flatten();
    let items = page
        .into_iter()
        .filter_map(|id| {
            let record = record(scope, &id).ok()?;
            let source = media_path(scope, &record.media).ok()?;
            if source.symlink_metadata().ok()?.len() != record.media.bytes {
                return None;
            }
            Some(AudioEntry {
                created_at: id.split_once('-')?.0.parse().ok()?,
                id,
                kind: record.kind,
                duration_ms: record.media.duration_ms?,
            })
        })
        .collect();
    Ok(AudioPage { items, next_cursor })
}

pub(super) fn import(
    scope: &Path,
    id: &str,
    project_dir: &Path,
    check_local: impl Fn() -> Result<(), ServiceError>,
) -> Result<Media, ServiceError> {
    let record = record(scope, id)?;
    let source = media_path(scope, &record.media)?;
    copy(project_dir, &source, &record.media, &check_local)
}

pub(super) fn playback_reference(scope: &Path, id: &str) -> Result<(PathBuf, Media), ServiceError> {
    let record = record(scope, id)?;
    Ok((media_relative(&record.media), record.media))
}

fn record(scope: &Path, id: &str) -> Result<Record, ServiceError> {
    if !valid_id(id) {
        return Err(errors::invalid());
    }
    let bytes = file_io::read(
        &scope.join("records"),
        Path::new(&format!("{id}.json")),
        RECORD_LIMIT,
    )?;
    let record: Record = serde_json::from_slice(&bytes).map_err(|_| errors::invalid())?;
    let media = &record.media;
    if media.resolved_kind() != MediaKind::Audio
        || manifest::media_reference(&media.hash, &media.ext) != Some(MediaKind::Audio)
        || media_registry::mime(&media.ext) != Some(media.mime.as_str())
        || media.bytes == 0
        || media.bytes > AUDIO_MAX_BYTES
        || media.duration_ms.is_none_or(|duration| duration == 0)
        || media.codec.as_ref().is_some_and(|codec| codec.len() > 64)
    {
        return Err(errors::invalid());
    }
    Ok(record)
}

fn media_path(scope: &Path, media: &Media) -> Result<PathBuf, ServiceError> {
    file_io::relative(scope, &media_relative(media))
}

fn media_relative(media: &Media) -> PathBuf {
    PathBuf::from(format!(
        "media/{}/{}.{}",
        &media.hash[..2],
        media.hash,
        media.ext
    ))
}

fn copy(
    destination: &Path,
    source: &Path,
    media: &Media,
    check_local: &impl Fn() -> Result<(), ServiceError>,
) -> Result<Media, ServiceError> {
    let meta = StreamMeta {
        ext: media.ext.clone(),
        source: "generated".into(),
        width: 0,
        height: 0,
        duration_ms: media.duration_ms,
        fps: None,
        has_audio: Some(true),
        codec: media.codec.clone(),
        rotation: None,
        vfr: None,
        bitrate_kbps: media.bitrate_kbps,
    };
    media_stream::install_stream_at(
        destination,
        source,
        MediaKind::Audio,
        meta,
        AUDIO_MAX_BYTES,
        Some((&media.hash, media.bytes)),
        check_local,
    )
}

#[cfg(test)]
#[path = "generated_audio_tests.rs"]
mod tests;
