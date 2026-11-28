//! Ed25519 manifest parsing, trusted verifier keys, and SHA-256 payload verification for `motion3d-v1`.
use std::collections::BTreeMap;

use exec_domain::reliability::ServiceError;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::MOTION3D_ABI;

const MANIFEST_FORMAT: &str = "exec-motion3d-component";
pub(super) const MAX_MANIFEST_BYTES: usize = 16 * 1024;

/// Release verifier key. The matching seed exists only in release CI (`MOTION3D_SIGNING_SEED_HEX`).
pub(super) const RELEASE_PUBKEY: [u8; 32] = [
    0x91, 0xcf, 0x8b, 0xc3, 0x53, 0x04, 0x4f, 0x9b, 0x6e, 0x9f, 0x5c, 0x72, 0xef, 0x35, 0xf2, 0x64,
    0xdb, 0x52, 0x60, 0x6c, 0xb7, 0x0c, 0xf8, 0xf0, 0x06, 0x8f, 0x2c, 0xc1, 0x24, 0x29, 0x71, 0x9f,
];

/// Dev key (public seed by design). Compiled only into debug and test builds, so release builds cannot trust it.
#[cfg(any(test, debug_assertions))]
const DEV_PUBKEY: [u8; 32] = [
    0xc6, 0x93, 0x6d, 0x65, 0xd8, 0xf4, 0x45, 0xae, 0xd0, 0x86, 0x1b, 0xe4, 0x5c, 0xb1, 0xfb, 0xba,
    0xad, 0xe9, 0xb2, 0xae, 0xd7, 0xab, 0xb5, 0x0f, 0xf5, 0x03, 0xca, 0x1d, 0xa3, 0xd7, 0x80, 0xc1,
];

pub(super) const REQUIRED_FILES: [(&str, usize, Option<&str>); 6] = [
    (
        "motion3d-runtime.iife.js",
        2 * 1024 * 1024,
        Some("text/javascript"),
    ),
    (
        "motion3d-host-bridge.js",
        256 * 1024,
        Some("text/javascript"),
    ),
    ("motion3d-realm.html", 32 * 1024, Some("text/html")),
    (
        "presets.json",
        128 * 1024,
        Some("application/json; charset=utf-8"),
    ),
    ("product-orbit.glb", 512 * 1024, Some("model/gltf-binary")),
    ("LICENSE.txt", 32 * 1024, None),
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ManifestFile {
    bytes: u64,
    sha256: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ComponentManifest {
    format: String,
    version: u64,
    abi: String,
    files: BTreeMap<String, ManifestFile>,
    signature: String,
}

#[derive(Serialize)]
struct CanonicalFile<'a> {
    bytes: u64,
    sha256: &'a str,
}

#[derive(Serialize)]
struct CanonicalPayload<'a> {
    abi: &'a str,
    files: BTreeMap<&'a str, CanonicalFile<'a>>,
    format: &'a str,
    version: u64,
}

/// Verified manifest metadata: per-file (bytes, sha256) from a signature-checked manifest, plus the manifest digest.
pub(super) struct Verified {
    pub files: BTreeMap<&'static str, (u64, String)>,
    pub digest: String,
}

pub(in crate::studio::video) fn err_unavail(msg: &'static str, retryable: bool) -> ServiceError {
    ServiceError::new("unavailable", msg, retryable)
}

pub(super) fn runtime_mime(file_name: &str) -> Result<&'static str, ServiceError> {
    REQUIRED_FILES
        .iter()
        .find(|(n, _, _)| *n == file_name)
        .and_then(|(_, _, m)| *m)
        .ok_or_else(|| {
            ServiceError::new("invalid_arguments", "Unsupported 3D runtime asset.", false)
        })
}

fn is_lower_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub(super) fn trusted_keys() -> Vec<&'static [u8; 32]> {
    #[cfg(any(test, debug_assertions))]
    {
        vec![&RELEASE_PUBKEY, &DEV_PUBKEY]
    }
    #[cfg(not(any(test, debug_assertions)))]
    {
        vec![&RELEASE_PUBKEY]
    }
}

/// Parses a manifest and checks its Ed25519 signature against exactly the supplied verifier keys.
pub(super) fn parse_and_verify_manifest_with(
    raw: &[u8],
    keys: &[&[u8; 32]],
) -> Result<Verified, ServiceError> {
    if raw.is_empty() || raw.len() > MAX_MANIFEST_BYTES {
        return Err(err_unavail(
            "3D component manifest exceeds size bounds.",
            false,
        ));
    }
    let m: ComponentManifest = serde_json::from_slice(raw)
        .map_err(|_| err_unavail("3D component manifest invalid.", false))?;
    if m.format != MANIFEST_FORMAT
        || m.version != 1
        || m.abi != MOTION3D_ABI
        || m.files.len() != REQUIRED_FILES.len()
        || !is_lower_hex(&m.signature, 128)
    {
        return Err(err_unavail("3D component manifest header mismatch.", false));
    }
    let (mut sorted, mut files) = (BTreeMap::new(), BTreeMap::new());
    for &(name, max_bytes, _) in &REQUIRED_FILES {
        let e = m
            .files
            .get(name)
            .ok_or_else(|| err_unavail("3D component file entry missing.", false))?;
        if e.bytes == 0 || e.bytes > max_bytes as u64 || !is_lower_hex(&e.sha256, 64) {
            return Err(err_unavail(
                "3D component file digest bounds invalid.",
                false,
            ));
        }
        sorted.insert(
            name,
            CanonicalFile {
                bytes: e.bytes,
                sha256: &e.sha256,
            },
        );
        files.insert(name, (e.bytes, e.sha256.clone()));
    }
    let canonical = serde_json::to_string(&CanonicalPayload {
        abi: &m.abi,
        files: sorted,
        format: &m.format,
        version: m.version,
    })
    .map_err(|_| err_unavail("3D component canonical encode failed.", false))?;
    let mut sig = [0_u8; 64];
    for (idx, slot) in sig.iter_mut().enumerate() {
        *slot = u8::from_str_radix(&m.signature[idx * 2..idx * 2 + 2], 16)
            .map_err(|_| err_unavail("3D signature decode failed.", false))?;
    }
    if !keys.iter().any(|key| {
        UnparsedPublicKey::new(&ED25519, key.as_slice())
            .verify(canonical.as_bytes(), &sig)
            .is_ok()
    }) {
        tracing::warn!(target: "studio-motion3d", "motion3d component signature verification failed");
        return Err(err_unavail(
            "3D component signature verification failed.",
            false,
        ));
    }
    Ok(Verified {
        files,
        digest: sha256_hex(canonical.as_bytes())[..16].to_owned(),
    })
}

pub(super) type SourcePayloads = Vec<(&'static str, Vec<u8>)>;

/// Verifies a source manifest and all of its payloads, returning the manifest digest and raw payload bytes.
pub(super) fn verify_source(
    raw: &[u8],
    keys: &[&[u8; 32]],
    mut load: impl FnMut(&'static str, usize) -> Result<Vec<u8>, ServiceError>,
) -> Result<(Verified, SourcePayloads), ServiceError> {
    let v = parse_and_verify_manifest_with(raw, keys)?;
    let mut out = Vec::with_capacity(REQUIRED_FILES.len());
    for &(name, max_bytes, _) in &REQUIRED_FILES {
        let (len, sha) = &v.files[name];
        let bytes = load(name, max_bytes)?;
        if bytes.len() as u64 != *len || sha256_hex(&bytes) != *sha {
            tracing::warn!(target: "studio-motion3d", file = name, "motion3d component file hash mismatch");
            return Err(err_unavail("3D component file hash mismatch.", false));
        }
        out.push((name, bytes));
    }
    Ok((v, out))
}
