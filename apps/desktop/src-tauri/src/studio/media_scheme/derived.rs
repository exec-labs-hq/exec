//! Derived-asset URI parsing and bounded read-only file responses for `exec-studio://`.
use std::path::Path;

use tauri::http::{header, Request, Response, StatusCode};

use super::ranges;
use super::{SchemeTarget, MAX_RESPONSE_BYTES};
use crate::studio::{
    file_io, manifest, media_lease::is_hex_token, state::Project,
    video::derive::allowed_derived_mime,
};

const MAX_DERIVED_SERVE_BYTES: usize = 512 * 1024 * 1024;

pub(super) fn parse_target(request: &Request<Vec<u8>>) -> Option<SchemeTarget> {
    let uri = request.uri();
    let (project, tail) = if uri.host() == Some("exec-studio.localhost") {
        uri.path().strip_prefix('/')?.split_once('/')?
    } else {
        (uri.host()?, uri.path().strip_prefix('/')?)
    };
    if !manifest::project_id(project) {
        return None;
    }
    if let Some(id) = tail.strip_prefix("generated-audio/") {
        if !crate::studio::generated_audio::valid_id(id) {
            return None;
        }
        return Some(SchemeTarget::GeneratedAudio {
            project: project.to_owned(),
            id: id.to_owned(),
        });
    }
    if let Some(rest) = tail.strip_prefix("export/") {
        let handle = rest.strip_suffix(".mp4")?;
        if !is_hex_token(handle) {
            return None;
        }
        return Some(SchemeTarget::Export {
            project: project.to_owned(),
            handle: handle.to_owned(),
        });
    }
    if let Some(rest) = tail.strip_prefix("font/") {
        let hash = rest.strip_suffix(".woff2")?;
        if !manifest::sha1_hex(hash) {
            return None;
        }
        return Some(SchemeTarget::Font {
            project: project.to_owned(),
            hash: hash.to_owned(),
        });
    }
    if let Some(rest) = tail.strip_prefix("motion/") {
        if let Some(hash) = rest.strip_suffix(".motion3d") {
            if !manifest::sha1_hex(hash) {
                return None;
            }
            return Some(SchemeTarget::Motion3d {
                project: project.to_owned(),
                hash: hash.to_owned(),
            });
        }
        if let Some(hash) = rest.strip_suffix(".html") {
            if !manifest::sha1_hex(hash) {
                return None;
            }
            return Some(SchemeTarget::Motion {
                project: project.to_owned(),
                hash: hash.to_owned(),
            });
        }
        if let Some(hash) = rest.strip_suffix(".woff2") {
            if !manifest::sha1_hex(hash) {
                return None;
            }
            return Some(SchemeTarget::Font {
                project: project.to_owned(),
                hash: hash.to_owned(),
            });
        }
        return None;
    }
    if let Some(rest) = tail.strip_prefix("model/") {
        let hash = rest.strip_suffix(".glb")?;
        if !manifest::sha1_hex(hash) {
            return None;
        }
        return Some(SchemeTarget::Model {
            project: project.to_owned(),
            hash: hash.to_owned(),
        });
    }
    if let Some(file) = tail.strip_prefix("runtime/motion3d-v1/") {
        if !super::motion3d::is_scheme_runtime_file(file) {
            return None;
        }
        return Some(SchemeTarget::RuntimeMotion3d {
            project: project.to_owned(),
            file: file.to_owned(),
        });
    }
    if let Some(rest) = tail.strip_prefix("derived/") {
        let (hash, file) = rest.split_once('/')?;
        if !manifest::sha1_hex(hash) || allowed_derived_mime(file).is_none() {
            return None;
        }
        return Some(SchemeTarget::Derived {
            project: project.to_owned(),
            hash: hash.to_owned(),
            file: file.to_owned(),
        });
    }
    let (hash, ext) = tail.split_once('.')?;
    let kind = manifest::media_reference(hash, ext)?;
    Some(SchemeTarget::Original {
        project: project.to_owned(),
        hash: hash.to_owned(),
        ext: ext.to_owned(),
        kind,
    })
}

pub(super) fn read_derived_response(
    project: &Project,
    hash: &str,
    file: &str,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    read_derived_response_capped(project, hash, file, range, MAX_RESPONSE_BYTES, false)
}

pub(super) fn read_derived_response_capped(
    project: &Project,
    hash: &str,
    file: &str,
    range: Option<&str>,
    max_response_bytes: usize,
    strict_range: bool,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let mime = allowed_derived_mime(file).ok_or(StatusCode::FORBIDDEN)?;
    if !manifest::sha1_hex(hash) {
        return Err(StatusCode::FORBIDDEN);
    }
    let relative = format!("media/derived/{hash}/{file}");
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
        MAX_DERIVED_SERVE_BYTES,
    )
    .map_err(|_| StatusCode::FORBIDDEN)?;
    let size = opened.len();
    let (start, end, partial) = match range {
        Some(spec) => match ranges::parse_range_capped(spec, size, max_response_bytes) {
            Some((start, end)) => (start, end, true),
            None if strict_range => return Err(StatusCode::RANGE_NOT_SATISFIABLE),
            None if size == 0 => (0, 0, false),
            None => (
                0,
                size.saturating_sub(1).min(max_response_bytes as u64 - 1),
                size > max_response_bytes as u64,
            ),
        },
        None if size == 0 => (0, 0, false),
        None => (
            0,
            size.saturating_sub(1).min(max_response_bytes as u64 - 1),
            size > max_response_bytes as u64,
        ),
    };
    let bytes = if size == 0 {
        Vec::new()
    } else {
        let length = (end - start + 1) as usize;
        read_slice(&handle, start, length).map_err(|_| StatusCode::FORBIDDEN)?
    };
    file_io::verify_handle(&handle, &path, &opened).map_err(|_| StatusCode::FORBIDDEN)?;

    let mut builder = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
    }
    builder
        .body(bytes)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

#[cfg(unix)]
fn read_slice(file: &std::fs::File, offset: u64, length: usize) -> std::io::Result<Vec<u8>> {
    use std::os::unix::fs::FileExt;
    let mut buf = vec![0_u8; length];
    file.read_exact_at(&mut buf, offset)?;
    Ok(buf)
}

#[cfg(not(unix))]
fn read_slice(_file: &std::fs::File, _offset: u64, _length: usize) -> std::io::Result<Vec<u8>> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "unsupported platform",
    ))
}
