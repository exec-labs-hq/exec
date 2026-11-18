//! Output validation for the paid image response (contracts 13.1 and 13.4). Sizes are
//! checked before allocation, each encoded string is dropped as soon as it is decoded,
//! and nothing from the response body is ever logged or evented.

use base64::{engine::general_purpose::STANDARD, Engine};
use exec_domain::reliability::ServiceError;
use serde::Deserialize;

use crate::studio::{host::errors, media_registry, raster};

pub(crate) const MAX_OUTPUT_BYTES: usize = 50 * 1024 * 1024;
const MAX_DIMENSION: u64 = 16384;

#[derive(Deserialize)]
pub(crate) struct Image {
    pub(crate) media_type: String,
    pub(crate) b64: String,
    /// The image bytes when the answer came as a binary container, so no base64 exists at all.
    #[serde(skip)]
    pub(crate) raw: Option<Vec<u8>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Status {
    Complete,
    Partial,
}

#[derive(Deserialize)]
pub(crate) struct Response {
    #[serde(default)]
    pub(crate) images: Vec<Image>,
    #[serde(default)]
    pub(crate) cost_usd: Option<String>,
    #[serde(default)]
    pub(crate) status: Option<Status>,
    #[serde(default)]
    pub(crate) requested: Option<usize>,
    #[serde(default)]
    pub(crate) failure_code: Option<String>,
}

impl Response {
    pub(crate) fn is_partial(&self) -> bool {
        matches!(self.status, Some(Status::Partial))
    }
}

/// One decoded, validated raster. `mime` is the sniffed type that equals the declared one.
pub(crate) struct Output {
    pub(crate) bytes: Vec<u8>,
    pub(crate) mime: &'static str,
}

/// The provider-reported decimal cost, or None when it is unknown. A reported zero is kept.
pub(crate) fn reported_cost(response: &Response) -> Option<String> {
    response
        .cost_usd
        .as_deref()
        .filter(|cost| decimal(cost))
        .map(str::to_owned)
}

/// `complete`'s existing decimal grammar: digits with an optional fractional part.
pub(crate) fn decimal(value: &str) -> bool {
    let (whole, fraction) = value.split_once('.').unwrap_or((value, "0"));
    value.len() <= 32
        && !whole.is_empty()
        && !fraction.is_empty()
        && whole
            .bytes()
            .chain(fraction.bytes())
            .all(|byte| byte.is_ascii_digit())
}

/// Exactly `count` images, or a declared partial batch bound to the requested count.
/// Each is a supported raster whose declared MIME matches its bytes,
/// within the 50 MiB and 16384 px limits. Consumes the response so encoded text is freed.
pub(crate) fn decode_all(response: Response, count: usize) -> Result<Vec<Output>, ServiceError> {
    let valid_count = if response.is_partial() {
        response.requested == Some(count)
            && (1..count).contains(&response.images.len())
            && response.failure_code.as_deref().is_some_and(|code| {
                !code.is_empty()
                    && code.len() <= 64
                    && code.bytes().all(|c| c.is_ascii_lowercase() || c == b'_')
            })
    } else {
        response.images.len() == count
            && response.requested.is_none()
            && response.failure_code.is_none()
    };
    if !valid_count {
        return Err(errors::unavailable());
    }
    let encoded_cap = MAX_OUTPUT_BYTES.div_ceil(3) * 4;
    let mut outputs = Vec::with_capacity(count);
    for image in response.images {
        let bytes = match image.raw {
            Some(raw) => raw,
            None => {
                if image.b64.len() > encoded_cap {
                    return Err(errors::too_large());
                }
                let bytes = STANDARD
                    .decode(image.b64.as_bytes())
                    .map_err(|_| errors::unavailable())?;
                drop(image.b64);
                bytes
            }
        };
        outputs.push(check(bytes, &image.media_type)?);
    }
    Ok(outputs)
}

fn check(bytes: Vec<u8>, declared: &str) -> Result<Output, ServiceError> {
    if bytes.is_empty() || bytes.len() > MAX_OUTPUT_BYTES {
        return Err(errors::too_large());
    }
    let ext = raster::extension(&bytes).ok_or_else(errors::unavailable)?;
    let mime = media_registry::mime(ext).ok_or_else(errors::unavailable)?;
    if mime != declared {
        return Err(errors::unavailable());
    }
    let image = raster::inspect(&bytes)?;
    if image.ext != ext
        || !(1..=MAX_DIMENSION).contains(&image.width)
        || !(1..=MAX_DIMENSION).contains(&image.height)
    {
        return Err(errors::unavailable());
    }
    Ok(Output { bytes, mime })
}
