//! `exec-studio://` target types and `.motion3d`, `.glb`, and `motion3d-v1` runtime handlers.

use std::path::Path;

use exec_domain::reliability::ServiceError;
use tauri::http::{header, Response, StatusCode};

use crate::studio::{
    checked_file::CheckedFile, host::errors, manifest, state::Project, video::motion3d_component,
};

pub(crate) const MAX_MOTION3D_BLOB_BYTES: usize = 131_072;
pub(crate) const MAX_GLB_BLOB_BYTES: usize = 33_554_432;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(in crate::studio::media_scheme) enum SchemeTarget {
    Original {
        project: String,
        hash: String,
        ext: String,
        kind: manifest::MediaKind,
    },
    Derived {
        project: String,
        hash: String,
        file: String,
    },
    Motion {
        project: String,
        hash: String,
    },
    Motion3d {
        project: String,
        hash: String,
    },
    Model {
        project: String,
        hash: String,
    },
    RuntimeMotion3d {
        project: String,
        file: String,
    },
    Font {
        project: String,
        hash: String,
    },
    Export {
        project: String,
        handle: String,
    },
    GeneratedAudio {
        project: String,
        id: String,
    },
}

impl SchemeTarget {
    pub(in crate::studio::media_scheme) fn project_id(&self) -> &str {
        match self {
            Self::Original { project, .. }
            | Self::Derived { project, .. }
            | Self::Motion { project, .. }
            | Self::Motion3d { project, .. }
            | Self::Model { project, .. }
            | Self::RuntimeMotion3d { project, .. }
            | Self::Font { project, .. }
            | Self::Export { project, .. }
            | Self::GeneratedAudio { project, .. } => project,
        }
    }

    pub(in crate::studio::media_scheme) fn hash(&self) -> &str {
        match self {
            Self::Original { hash, .. }
            | Self::Derived { hash, .. }
            | Self::Motion { hash, .. }
            | Self::Motion3d { hash, .. }
            | Self::Model { hash, .. }
            | Self::Font { hash, .. } => hash,
            Self::RuntimeMotion3d { file, .. } => file,
            Self::Export { handle, .. } => handle,
            Self::GeneratedAudio { id, .. } => id,
        }
    }
}

pub(in crate::studio::media_scheme) fn is_scheme_runtime_file(file: &str) -> bool {
    matches!(
        file,
        "motion3d-host-bridge.js" | "motion3d-runtime.iife.js" | "motion3d-realm.html"
    )
}

/// Single Rust GLB gate: the full validator shared by import, MCP, package, scheme and staging.
pub(crate) fn verify_glb_bytes(bytes: &[u8]) -> Result<(), ServiceError> {
    super::glb_validate::validate_glb(bytes).map_err(|_| errors::invalid())
}

pub(in crate::studio) fn read_verified_glb(
    root: &Path,
    relative: &Path,
    hash: &str,
) -> Result<Vec<u8>, ServiceError> {
    let checked = CheckedFile::open(root, relative, MAX_GLB_BLOB_BYTES, None)?;
    let bytes = checked.read(MAX_GLB_BLOB_BYTES)?;
    verify_glb_bytes(&bytes)?;
    if !super::motion::motion_hash_matches(&bytes, hash) {
        return Err(errors::invalid());
    }
    Ok(bytes)
}

pub(super) fn read_motion3d_response(
    project: &Project,
    hash: &str,
) -> Result<Response<Vec<u8>>, StatusCode> {
    motion3d_component::check_enabled().map_err(|_| StatusCode::FORBIDDEN)?;
    if !manifest::sha1_hex(hash) {
        return Err(StatusCode::FORBIDDEN);
    }
    let relative = format!("media/{}/{hash}.motion3d", &hash[..2]);
    let full = project.directory.join(&relative);
    if matches!(&full.symlink_metadata(), Err(err) if err.kind() == std::io::ErrorKind::NotFound) {
        return Err(StatusCode::NOT_FOUND);
    }
    let checked = CheckedFile::open(
        &project.directory,
        Path::new(&relative),
        MAX_MOTION3D_BLOB_BYTES,
        None,
    )
    .map_err(|_| StatusCode::FORBIDDEN)?;
    let bytes = checked
        .read(MAX_MOTION3D_BLOB_BYTES)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    if bytes.is_empty()
        || !super::motion::motion_hash_matches(&bytes, hash)
        || std::str::from_utf8(&bytes).is_err()
    {
        return Err(StatusCode::FORBIDDEN);
    }
    build_strict_response("application/json; charset=utf-8", bytes)
}

pub(super) fn read_model_response(
    project: &Project,
    hash: &str,
) -> Result<Response<Vec<u8>>, StatusCode> {
    motion3d_component::check_enabled().map_err(|_| StatusCode::FORBIDDEN)?;
    if !manifest::sha1_hex(hash) {
        return Err(StatusCode::FORBIDDEN);
    }
    let relative = format!("media/{}/{hash}.glb", &hash[..2]);
    let full = project.directory.join(&relative);
    if matches!(&full.symlink_metadata(), Err(err) if err.kind() == std::io::ErrorKind::NotFound) {
        return Err(StatusCode::NOT_FOUND);
    }
    let bytes = read_verified_glb(&project.directory, Path::new(&relative), hash)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    build_strict_response("model/gltf-binary", bytes)
}

pub(super) async fn serve_runtime_response(
    app_data_dir: &Path,
    file: &str,
) -> Result<Response<Vec<u8>>, StatusCode> {
    if !is_scheme_runtime_file(file) {
        return Err(StatusCode::FORBIDDEN);
    }
    let (mime, bytes) = motion3d_component::ensure_and_read_runtime_file(app_data_dir, file)
        .await
        .map_err(|err| match err.code.as_str() {
            "unavailable" if err.retryable => StatusCode::SERVICE_UNAVAILABLE,
            _ => StatusCode::FORBIDDEN,
        })?;
    build_strict_response(mime, bytes)
}

fn build_strict_response(
    mime: &'static str,
    bytes: Vec<u8>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, bytes.len())
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(bytes)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}
