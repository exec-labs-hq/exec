//! Read-only auditioning of account-scoped generated audio.
use std::{
    io::{Read, Seek, SeekFrom},
    path::Path,
};

use tauri::http::{header, Response, StatusCode};

use super::{fast_path::MAX_AV_RESPONSE_BYTES, ranges};
use crate::studio::{file_io, generated_audio, manifest::AUDIO_MAX_BYTES};

pub(in crate::studio) fn read_response(
    scope: &Path,
    id: &str,
    range: Option<&str>,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let (relative, media) =
        generated_audio::playback_reference(scope, id).map_err(|_| StatusCode::FORBIDDEN)?;
    let (mut file, path, metadata) = file_io::open_read(scope, &relative, AUDIO_MAX_BYTES as usize)
        .map_err(|_| StatusCode::FORBIDDEN)?;
    let size = metadata.len();
    if size != media.bytes {
        return Err(StatusCode::FORBIDDEN);
    }
    let (start, end, partial) = match range {
        Some(spec) => {
            let (start, end) = ranges::parse_range_capped(spec, size, MAX_AV_RESPONSE_BYTES)
                .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;
            (start, end, true)
        }
        None => (
            0,
            (size - 1).min(MAX_AV_RESPONSE_BYTES as u64 - 1),
            size > MAX_AV_RESPONSE_BYTES as u64,
        ),
    };
    let mut bytes = vec![0; (end - start + 1) as usize];
    file.seek(SeekFrom::Start(start))
        .and_then(|_| file.read_exact(&mut bytes))
        .map_err(|_| StatusCode::FORBIDDEN)?;
    file_io::verify_handle(&file, &path, &metadata).map_err(|_| StatusCode::FORBIDDEN)?;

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
    builder
        .body(bytes)
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

#[cfg(test)]
#[test]
fn generated_audio_library_uri_requires_a_console_get_and_an_exact_record_id() {
    use super::{request_target, SchemeTarget};
    use tauri::http::Request;

    let project = "cp_12345678-1234-1234-1234-123456789abc";
    let id = "1795340000000-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let target = |label: &str, method: &str, path: &str| {
        request_target(
            label,
            &Request::builder()
                .method(method)
                .uri(format!("exec-studio://{project}/generated-audio/{path}"))
                .body(Vec::new())
                .unwrap(),
        )
    };
    assert_eq!(
        target("console", "GET", id),
        Ok(SchemeTarget::GeneratedAudio {
            project: project.to_owned(),
            id: id.to_owned(),
        })
    );
    assert_eq!(target("auth", "GET", id), Err(StatusCode::FORBIDDEN));
    assert_eq!(
        target("console", "POST", id),
        Err(StatusCode::METHOD_NOT_ALLOWED)
    );
    for invalid in ["another-file.mp3", "../media", "%2e%2e/secret"] {
        assert_eq!(
            target("console", "GET", invalid),
            Err(StatusCode::FORBIDDEN)
        );
    }
}
