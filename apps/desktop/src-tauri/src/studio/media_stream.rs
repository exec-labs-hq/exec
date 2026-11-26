//! Streaming content-addressed media installation without whole-file RAM buffers.
use std::fs::File;
use std::io::Write;
use std::path::Path;

use exec_domain::reliability::ServiceError;
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};

#[path = "media_stream_io.rs"]
mod io;
#[cfg(test)]
pub(crate) use io::STREAM_CHUNK_BYTES;
use io::{
    create_exclusive_part, ensure_media_dir, open_checked_source, read_chunk,
    verify_existing_stream,
};

use super::{
    checked_file::{DirectoryChain, Identity},
    host::errors,
    manifest, media_registry, no_replace,
    state::Project,
};

#[derive(Clone, Debug)]
pub(crate) struct StreamMeta {
    pub(crate) ext: String,
    pub(crate) source: String,
    pub(crate) width: u64,
    pub(crate) height: u64,
    pub(crate) duration_ms: Option<u64>,
    pub(crate) fps: Option<f64>,
    pub(crate) has_audio: Option<bool>,
    pub(crate) codec: Option<String>,
    pub(crate) rotation: Option<u16>,
    pub(crate) vfr: Option<bool>,
    pub(crate) bitrate_kbps: Option<u64>,
}

pub(crate) fn install_stream(
    project: &Project,
    source_path: &Path,
    kind: manifest::MediaKind,
    meta: StreamMeta,
    check_local: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    install_stream_with_cap(
        project,
        source_path,
        kind,
        meta,
        manifest::max_bytes_for_kind(kind),
        check_local,
    )
}

pub(crate) fn install_stream_with_cap(
    project: &Project,
    source_path: &Path,
    kind: manifest::MediaKind,
    meta: StreamMeta,
    cap_bytes: u64,
    check_local: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    install_stream_at(
        &project.directory,
        source_path,
        kind,
        meta,
        cap_bytes,
        None,
        check_local,
    )
}

/// Installs the same streamed CAS format into a checked project or private Editor library directory.
pub(super) fn install_stream_at(
    directory: &Path,
    source_path: &Path,
    kind: manifest::MediaKind,
    meta: StreamMeta,
    cap_bytes: u64,
    expected: Option<(&str, u64)>,
    check_local: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    check_local()?;
    let source = open_checked_source(source_path, cap_bytes)?;
    install_open_stream_at(
        directory,
        source,
        kind,
        meta,
        cap_bytes,
        expected,
        check_local,
    )
}

/// Installs an already-admitted descriptor without resolving its pathname a second time.
pub(super) fn install_open_stream_at(
    directory: &Path,
    mut source: File,
    kind: manifest::MediaKind,
    meta: StreamMeta,
    cap_bytes: u64,
    expected: Option<(&str, u64)>,
    check_local: impl Fn() -> Result<(), ServiceError>,
) -> Result<manifest::Media, ServiceError> {
    if manifest::media_reference(&"0".repeat(40), &meta.ext) != Some(kind) {
        return Err(errors::invalid());
    }
    let mime = media_registry::mime(&meta.ext).ok_or_else(errors::invalid)?;
    check_local()?;

    let media_root = ensure_media_dir(directory, &["media"])?;
    let (mut part_file, mut guard) = create_exclusive_part(&media_root)?;

    let (hash, written) = stream_and_hash(&mut source, &mut part_file, cap_bytes, &check_local)?;
    if expected.is_some_and(|(digest, bytes)| hash != digest || written != bytes) {
        return Err(errors::invalid());
    }
    part_file.sync_all().map_err(|_| errors::invalid())?;
    let part_meta = part_file.metadata().map_err(|_| errors::invalid())?;
    if Identity::of(&part_meta)? != guard.identity {
        return Err(errors::invalid());
    }
    drop(part_file);

    let prefix_dir = ensure_media_dir(directory, &["media", &hash[..2]])?;
    let parents = DirectoryChain::capture(&prefix_dir)?;
    let file_name = format!("{hash}.{}", meta.ext);
    let destination = prefix_dir.join(&file_name);
    let result = build_media_record(kind, hash.clone(), mime, written, meta);

    match destination.symlink_metadata() {
        Ok(_) => {
            verify_existing_stream(&prefix_dir, Path::new(&file_name), written, &hash)?;
            check_local()?;
            return Ok(result);
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(errors::invalid()),
    }

    check_local()?;
    parents.verify()?;
    if guard
        .path
        .symlink_metadata()
        .ok()
        .and_then(|meta| Identity::of(&meta).ok())
        != Some(guard.identity)
    {
        return Err(errors::invalid());
    }

    match no_replace::publish(&guard.path, &destination) {
        Ok(()) => {
            guard.published = true;
            parents.verify()?;
            exec_domain::fs::sync_parent_directory(&prefix_dir);
            check_local()?;
            Ok(result)
        }
        Err(err) if err.code == "name_taken" => {
            parents.verify()?;
            verify_existing_stream(&prefix_dir, Path::new(&file_name), written, &hash)?;
            check_local()?;
            Ok(result)
        }
        Err(err) => Err(err),
    }
}

fn stream_and_hash(
    source: &mut File,
    part: &mut File,
    cap_bytes: u64,
    check_local: &impl Fn() -> Result<(), ServiceError>,
) -> Result<(String, u64), ServiceError> {
    let mut hasher = Context::new(&SHA1_FOR_LEGACY_USE_ONLY);
    let mut buf = vec![0_u8; io::STREAM_CHUNK_BYTES];
    let mut written: u64 = 0;

    loop {
        check_local()?;
        let count = read_chunk(source, &mut buf)?;
        if count == 0 {
            break;
        }
        let next = written
            .checked_add(count as u64)
            .ok_or_else(errors::too_large)?;
        if next > cap_bytes {
            return Err(errors::too_large());
        }
        hasher.update(&buf[..count]);
        part.write_all(&buf[..count])
            .map_err(|_| errors::invalid())?;
        written = next;
    }
    if written == 0 {
        return Err(errors::invalid());
    }
    let hash: String = hasher
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok((hash, written))
}

fn build_media_record(
    kind: manifest::MediaKind,
    hash: String,
    mime: &str,
    bytes: u64,
    meta: StreamMeta,
) -> manifest::Media {
    manifest::Media {
        hash,
        ext: meta.ext,
        mime: mime.to_owned(),
        bytes,
        width: meta.width,
        height: meta.height,
        source: meta.source,
        kind: Some(kind),
        duration_ms: meta.duration_ms,
        fps: meta.fps,
        has_audio: meta.has_audio,
        codec: meta.codec,
        rotation: meta.rotation,
        vfr: meta.vfr,
        bitrate_kbps: meta.bitrate_kbps,
    }
}

#[cfg(test)]
#[path = "media_stream_tests.rs"]
mod tests;
