//! Motion `.html` fragment URI serving (`exec-studio://<project>/motion/<hash>.html`, <=128 KiB, hash checked)
//! and original image response helper so `media_scheme.rs` stays well below 300 lines.
use std::path::Path;
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use ring::digest::{digest, Algorithm, SHA1_FOR_LEGACY_USE_ONLY, SHA256};
use tauri::http::{header, Response, StatusCode};

use super::{derived, ranges, SchemeTarget, MAX_RESPONSE_BYTES};
use crate::studio::{
    file_io, host::errors, manifest, media_registry::MediaRegistry, state::Project,
};

pub(super) const MAX_MOTION_BLOB_BYTES: usize = 131_072;
pub(super) const MAX_FONT_BLOB_BYTES: usize = 4 * 1024 * 1024;

pub(in crate::studio::media_scheme) fn require_current_project(
    admitted: &Arc<Project>,
    generation: u64,
    current: Result<Arc<Project>, ServiceError>,
) -> Result<(), ServiceError> {
    let current = current?;
    if !Arc::ptr_eq(&current, admitted)
        || current
            .generation
            .load(std::sync::atomic::Ordering::Acquire)
            != generation
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

pub(super) fn serve_target_blocking(
    registry: &MediaRegistry,
    project: &Arc<Project>,
    target: SchemeTarget,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    match target {
        SchemeTarget::Original { hash, ext, .. } => {
            read_original_response(registry, project, &hash, &ext, range)
                .map_err(|_| StatusCode::FORBIDDEN)
        }
        SchemeTarget::Derived { hash, file, .. } => {
            derived::read_derived_response(project, &hash, &file, range)
        }
        SchemeTarget::Motion { hash, .. } => read_motion_response(project, &hash),
        SchemeTarget::Motion3d { hash, .. } => {
            super::motion3d::read_motion3d_response(project, &hash)
        }
        SchemeTarget::Model { hash, .. } => super::motion3d::read_model_response(project, &hash),
        SchemeTarget::Font { hash, .. } => read_font_response(project, &hash),
        SchemeTarget::RuntimeMotion3d { .. }
        | SchemeTarget::Export { .. }
        | SchemeTarget::GeneratedAudio { .. } => Err(StatusCode::FORBIDDEN),
    }
}

pub(super) fn read_original_response(
    registry: &MediaRegistry,
    project: &Arc<Project>,
    hash: &str,
    ext: &str,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, ServiceError> {
    let media = registry.resolve(project, hash, ext)?;
    let size = media.size();
    let requested = range.and_then(|spec| ranges::parse_range(spec, size));
    let (start, end, partial) = match requested {
        Some((start, end)) => (start, end, true),
        None => (
            0,
            size.saturating_sub(1).min(MAX_RESPONSE_BYTES as u64 - 1),
            size > MAX_RESPONSE_BYTES as u64,
        ),
    };
    let length = (end - start + 1) as usize;
    let bytes = media.read(start, length)?;
    let mut builder = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, media.mime)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    builder.body(bytes).map_err(|_| errors::unavailable())
}

pub(super) fn read_motion_response(
    project: &Project,
    hash: &str,
) -> Result<Response<Vec<u8>>, StatusCode> {
    if !manifest::sha1_hex(hash) {
        return Err(StatusCode::FORBIDDEN);
    }
    let relative = format!("media/{}/{hash}.html", &hash[..2]);
    let full = project.directory.join(&relative);
    if matches!(
        full.symlink_metadata(),
        Err(ref err) if err.kind() == std::io::ErrorKind::NotFound
    ) {
        return Err(StatusCode::NOT_FOUND);
    }
    let (handle, path, opened) = file_io::open_read(
        &project.directory,
        Path::new(&relative),
        MAX_MOTION_BLOB_BYTES,
    )
    .map_err(|_| StatusCode::FORBIDDEN)?;
    let size = opened.len();
    if size == 0 || size > MAX_MOTION_BLOB_BYTES as u64 {
        return Err(StatusCode::FORBIDDEN);
    }
    let bytes = read_all_checked(&handle, size as usize).map_err(|_| StatusCode::FORBIDDEN)?;
    file_io::verify_handle(&handle, &path, &opened).map_err(|_| StatusCode::FORBIDDEN)?;

    if !motion_hash_matches(&bytes, hash) || std::str::from_utf8(&bytes).is_err() {
        return Err(StatusCode::FORBIDDEN);
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(bytes)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

pub(super) fn read_font_response(
    project: &Project,
    hash: &str,
) -> Result<Response<Vec<u8>>, StatusCode> {
    if !manifest::sha1_hex(hash) {
        return Err(StatusCode::FORBIDDEN);
    }
    let relative = format!("media/{}/{hash}.woff2", &hash[..2]);
    let full = project.directory.join(&relative);
    if matches!(
        &full.symlink_metadata(),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound
    ) {
        return Err(StatusCode::NOT_FOUND);
    }
    let bytes = read_verified_font(&project.directory, Path::new(&relative), hash)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "font/woff2")
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(bytes)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

pub(in crate::studio) fn read_verified_font(
    root: &Path,
    relative: &Path,
    hash: &str,
) -> Result<Vec<u8>, ServiceError> {
    let bytes = file_io::read(root, relative, MAX_FONT_BLOB_BYTES)?;
    if bytes.len() < 48 || &bytes[..4] != b"wOF2" || !motion_hash_matches(&bytes, hash) {
        return Err(errors::invalid());
    }
    Ok(bytes)
}

pub(in crate::studio) fn motion_hash_matches(bytes: &[u8], hash: &str) -> bool {
    fn matches(bytes: &[u8], hash: &str, algorithm: &'static Algorithm) -> bool {
        let actual: String = digest(algorithm, bytes).as_ref()[..20]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        actual == hash
    }

    // Previously seeded templates used the first 20 bytes of SHA-256.
    matches(bytes, hash, &SHA1_FOR_LEGACY_USE_ONLY) || matches(bytes, hash, &SHA256)
}

#[cfg(test)]
#[test]
fn motion_integrity_accepts_both_template_address_formats() {
    let source = b"<template></template>";
    for hash in [
        "3de4a812e67eeb531f00ecaa471bdebf7ebb5115",
        "a3f83c203801aec76992765f9bee184b00ccdf99",
    ] {
        assert!(motion_hash_matches(source, hash));
        assert!(!motion_hash_matches(b"<template>changed</template>", hash));
    }
}

#[cfg(unix)]
fn read_all_checked(file: &std::fs::File, length: usize) -> std::io::Result<Vec<u8>> {
    use std::os::unix::fs::FileExt;
    let mut buf = vec![0_u8; length];
    file.read_exact_at(&mut buf, 0)?;
    Ok(buf)
}

#[cfg(not(unix))]
fn read_all_checked(_file: &std::fs::File, _length: usize) -> std::io::Result<Vec<u8>> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "unsupported platform",
    ))
}
