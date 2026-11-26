//! Streaming cloud download for `POST v1/media/audio` (SL10).
//!
//! Streams audio chunks directly to a caller-owned writer (a staging `.part` file on disk)
//! without allocating a whole-file `Vec<u8>`, enforcing Content-Type, a 32 MiB byte cap,
//! and per-chunk cancellation fences.

use super::errors::{cloud_unavailable, server_error};
use super::profile::IMAGE_ERROR_MAX_BYTES;
use super::telemetry::CallTrace;
use super::{CloudApiClient, Request};
use crate::reliability::ServiceError;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StreamOutcome {
    pub content_type: String,
    pub generation_id: Option<String>,
    pub model: Option<String>,
    pub cost_usd: Option<String>,
    pub bytes_written: u64,
}

#[derive(Clone, Debug)]
pub struct StreamFailure {
    pub error: ServiceError,
    pub generation_id: Option<String>,
}

fn header_string(headers: &reqwest::header::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 256)
        .map(str::to_owned)
}

fn is_supported_audio_mime(mime: &str) -> bool {
    matches!(
        mime,
        "audio/mpeg"
            | "audio/mp3"
            | "audio/wav"
            | "audio/x-wav"
            | "audio/wave"
            | "audio/mp4"
            | "audio/m4a"
            | "audio/x-m4a"
            | "audio/aac"
            | "audio/x-aac"
            | "audio/aiff"
            | "audio/x-aiff"
    )
}

fn audio_too_large() -> ServiceError {
    ServiceError::new(
        "audio_too_large",
        "Generated audio exceeds the 32 MB maximum limit.",
        false,
    )
}

fn invalid_audio_response() -> ServiceError {
    ServiceError::new(
        "invalid_audio_response",
        "The audio service returned an unreadable file. Try again.",
        false,
    )
}

#[allow(clippy::result_large_err)]
pub async fn send_authorized_stream<F, W, C>(
    client: &CloudApiClient,
    bearer_token: &str,
    request: Request<'_>,
    before_dispatch: F,
    mut on_chunk: W,
    mut check_chunk: C,
) -> Result<StreamOutcome, StreamFailure>
where
    F: FnOnce() -> Result<(), ServiceError>,
    W: FnMut(&[u8]) -> Result<(), ServiceError>,
    C: FnMut() -> Result<(), ServiceError>,
{
    let profile = request.media_profile.ok_or_else(|| StreamFailure {
        error: ServiceError::new(
            "invalid_request",
            "Streaming requires a media profile.",
            false,
        ),
        generation_id: None,
    })?;
    let url = client
        .url(request.segments, request.query)
        .map_err(|error| StreamFailure {
            error,
            generation_id: None,
        })?;
    let trace = CallTrace::start();
    let method = request.method.clone();
    let mut outgoing = client
        .image_http
        .request(request.method, url)
        .bearer_auth(bearer_token)
        .header("traceparent", trace.traceparent())
        .timeout(profile.deadline());
    for (name, value) in request.headers {
        outgoing = outgoing.header(*name, value);
    }
    if let Some(body) = request.body {
        outgoing = outgoing.json(&body);
    }
    before_dispatch().map_err(|error| StreamFailure {
        error,
        generation_id: None,
    })?;

    let mut response = outgoing.send().await.map_err(|error| {
        trace.unreachable(&method, request.segments, &error);
        StreamFailure {
            error: cloud_unavailable(),
            generation_id: None,
        }
    })?;
    let status = response.status();
    trace.responded(&method, request.segments, status, response.headers());
    let header_gen_id = header_string(response.headers(), "x-exec-generation-id");
    let model = header_string(response.headers(), "x-exec-model");
    let cost_usd = header_string(response.headers(), "x-exec-cost-usd");

    if !status.is_success() {
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| StreamFailure {
            error: cloud_unavailable(),
            generation_id: header_gen_id.clone(),
        })? {
            if body.len().saturating_add(chunk.len()) > IMAGE_ERROR_MAX_BYTES {
                break;
            }
            body.extend_from_slice(&chunk);
        }
        let body_gen_id = serde_json::from_slice::<serde_json::Value>(&body)
            .ok()
            .and_then(|v| {
                v.get("error")?
                    .get("generation_id")?
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 128)
                    .map(str::to_owned)
            });
        return Err(StreamFailure {
            error: server_error(status, &body),
            generation_id: header_gen_id.or(body_gen_id),
        });
    }

    let raw_ct = header_string(response.headers(), "content-type").unwrap_or_default();
    let mime = raw_ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !is_supported_audio_mime(&mime) {
        return Err(StreamFailure {
            error: invalid_audio_response(),
            generation_id: header_gen_id,
        });
    }

    let max_bytes = profile.max_bytes() as u64;
    if response
        .content_length()
        .is_some_and(|declared| declared > max_bytes)
    {
        return Err(StreamFailure {
            error: audio_too_large(),
            generation_id: header_gen_id,
        });
    }

    let mut written: u64 = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| StreamFailure {
        error: cloud_unavailable(),
        generation_id: header_gen_id.clone(),
    })? {
        if chunk.is_empty() {
            continue;
        }
        check_chunk().map_err(|error| StreamFailure {
            error,
            generation_id: header_gen_id.clone(),
        })?;
        let next = written
            .checked_add(chunk.len() as u64)
            .filter(|total| *total <= max_bytes)
            .ok_or_else(|| StreamFailure {
                error: audio_too_large(),
                generation_id: header_gen_id.clone(),
            })?;
        on_chunk(&chunk).map_err(|error| StreamFailure {
            error,
            generation_id: header_gen_id.clone(),
        })?;
        written = next;
    }

    if written == 0 {
        return Err(StreamFailure {
            error: invalid_audio_response(),
            generation_id: header_gen_id,
        });
    }

    Ok(StreamOutcome {
        content_type: mime,
        generation_id: header_gen_id,
        model,
        cost_usd,
        bytes_written: written,
    })
}
