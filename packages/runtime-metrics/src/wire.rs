//! The batch format shared by every producer and the API: deltas only.
//!
//! A counter sample carries `v`. A histogram sample carries `b` (one count per
//! catalog bucket plus a final overflow count, not cumulative) and `s`, the sum.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Batch format version. The API refuses any other.
pub const VERSION: u32 = 1;
/// Maximum serialized JSON byte size of one chunked `Batch` (`48 KiB`), leaving
/// headroom for upload metadata under the `64 KiB` spool and API body limits.
pub const MAX_CHUNK_BYTES: usize = 48 * 1024;
const EMPTY_BATCH_OVERHEAD: usize = b"{\"v\":1,\"samples\":[]}".len();

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sample {
    #[serde(rename = "n")]
    pub name: String,
    #[serde(rename = "l", default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<String, String>,
    #[serde(rename = "v", default, skip_serializing_if = "is_zero")]
    pub value: f64,
    #[serde(rename = "b", default, skip_serializing_if = "Vec::is_empty")]
    pub buckets: Vec<u64>,
    #[serde(rename = "s", default, skip_serializing_if = "is_zero")]
    pub sum: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    #[serde(rename = "v")]
    pub version: u32,
    pub samples: Vec<Sample>,
}

impl Batch {
    pub fn new(samples: Vec<Sample>) -> Self {
        Self {
            version: VERSION,
            samples,
        }
    }
}

/// Splits `samples` into valid `Batch` chunks of at most `MAX_BATCH_SAMPLES`
/// samples and at most `MAX_CHUNK_BYTES` bytes when serialized as JSON.
pub fn chunk_samples(samples: &[Sample]) -> Vec<Batch> {
    let mut chunks = Vec::new();
    let mut current: Vec<Sample> = Vec::new();
    let mut current_bytes = EMPTY_BATCH_OVERHEAD;

    for sample in samples {
        let Ok(encoded) = serde_json::to_vec(sample) else {
            continue;
        };
        let sample_len = encoded.len();
        if EMPTY_BATCH_OVERHEAD + sample_len > MAX_CHUNK_BYTES {
            continue;
        }
        let comma = usize::from(!current.is_empty());
        if !current.is_empty()
            && (current.len() >= crate::MAX_BATCH_SAMPLES
                || current_bytes + comma + sample_len > MAX_CHUNK_BYTES)
        {
            chunks.push(Batch::new(std::mem::take(&mut current)));
            current_bytes = EMPTY_BATCH_OVERHEAD;
        }
        if !current.is_empty() {
            current_bytes += 1;
        }
        current_bytes += sample_len;
        current.push(sample.clone());
    }
    if !current.is_empty() {
        chunks.push(Batch::new(current));
    }
    chunks
}

fn is_zero(value: &f64) -> bool {
    *value == 0.0
}
