//! The paid image answer, in either of its two forms (RFC-B5, REV-031).
//!
//! The server sends JSON with each image as base64 unless this client names the binary type in
//! `Accept` (`EXEC_OPT_MEDIA_STREAM`). The binary form is: 8 magic bytes, a big-endian `u32`
//! manifest length, the JSON manifest, then every image's bytes back to back. The magic can never
//! start a JSON document, so the first bytes tell the forms apart and a client that asked for one
//! and received the other still decodes the answer it paid for.
//!
//! The transport has already bounded the whole body by the request profile. Everything else is
//! bounded here before any allocation that depends on the server: the manifest, the image count,
//! each image, and the exact total, so trailing or missing bytes make the answer unusable instead
//! of silently accepted.

use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use super::outputs::{Image, Response, Status, MAX_OUTPUT_BYTES};

pub(crate) const MEDIA_TYPE: &str = "application/vnd.exec.images+bin";
const MAGIC: &[u8; 8] = b"EXIMG1\r\n";
const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_IMAGES: usize = 4;

#[derive(Deserialize)]
struct ImageEntry {
    media_type: String,
    bytes: usize,
}

#[derive(Deserialize)]
struct Manifest {
    #[serde(default)]
    images: Vec<ImageEntry>,
    #[serde(default)]
    cost_usd: Option<String>,
    #[serde(default)]
    status: Option<Status>,
    #[serde(default)]
    requested: Option<usize>,
    #[serde(default)]
    failure_code: Option<String>,
}

fn invalid() -> ServiceError {
    ServiceError::new(
        "cloud_response_invalid",
        "The image answer could not be read.",
        false,
    )
}

/// Reads either form. After a purchase any error here is an unknown outcome to the caller, as a
/// malformed JSON answer always was.
pub(crate) fn parse_reply(mut body: Vec<u8>) -> Result<Response, ServiceError> {
    if !body.starts_with(MAGIC) {
        return serde_json::from_slice(&body).map_err(|_| invalid());
    }
    let length_at = MAGIC.len();
    let header: [u8; 4] = body
        .get(length_at..length_at + 4)
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or_else(invalid)?;
    let manifest_len = u32::from_be_bytes(header) as usize;
    let manifest_at = length_at + 4;
    let data_at = manifest_at
        .checked_add(manifest_len)
        .filter(|end| manifest_len <= MAX_MANIFEST_BYTES && *end <= body.len())
        .ok_or_else(invalid)?;
    let manifest: Manifest =
        serde_json::from_slice(&body[manifest_at..data_at]).map_err(|_| invalid())?;
    if manifest.images.len() > MAX_IMAGES {
        return Err(invalid());
    }
    let mut total = 0usize;
    for entry in &manifest.images {
        if entry.bytes == 0 || entry.bytes > MAX_OUTPUT_BYTES {
            return Err(invalid());
        }
        total = total.checked_add(entry.bytes).ok_or_else(invalid)?;
    }
    if total != body.len() - data_at {
        return Err(invalid());
    }
    // Peel images off the end so the body shrinks as they are taken: the peak is the body plus one
    // image, not the body plus all of them.
    let mut images = Vec::with_capacity(manifest.images.len());
    let mut end = body.len();
    for entry in manifest.images.into_iter().rev() {
        end -= entry.bytes;
        images.push(Image {
            media_type: entry.media_type,
            b64: String::new(),
            raw: Some(body.split_off(end)),
        });
    }
    images.reverse();
    Ok(Response {
        images,
        cost_usd: manifest.cost_usd,
        status: manifest.status,
        requested: manifest.requested,
        failure_code: manifest.failure_code,
    })
}
