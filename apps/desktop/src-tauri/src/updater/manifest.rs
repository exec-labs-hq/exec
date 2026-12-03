//! Release manifest parsing, URL policy, Semver comparison, and Ed25519 verification.

use std::collections::BTreeMap;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;

pub(crate) const MAX_UPDATE_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_MANIFEST_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ManifestError {
    InvalidUrl,
    InvalidJson,
    UnsupportedSchema,
    InvalidVersion,
    MissingPlatform,
    InvalidSize,
    InvalidDigest,
    BadSignature,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Semver {
    pub core: (u64, u64, u64),
    pub is_release: bool,
    pub prerelease: String,
}

impl Semver {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let no_build = match raw.trim().split_once('+') {
            Some((l, b)) if valid_idents(b) => l,
            Some(_) => return None,
            None => raw.trim(),
        };
        let (core_s, is_release, prerelease) = match no_build.split_once('-') {
            Some((l, pre)) if valid_idents(pre) => (l, false, pre.to_owned()),
            Some(_) => return None,
            None => (no_build, true, String::new()),
        };
        let mut p = core_s.split('.');
        let core = (num(p.next()?)?, num(p.next()?)?, num(p.next()?)?);
        p.next().is_none().then_some(Self {
            core,
            is_release,
            prerelease,
        })
    }

    pub(crate) fn is_eligible_upgrade_from(&self, current: &Self) -> bool {
        self.is_release && self > current
    }
}

fn num(s: &str) -> Option<u64> {
    let valid = !s.is_empty()
        && s.bytes().all(|b| b.is_ascii_digit())
        && (s.len() == 1 || !s.starts_with('0'));
    valid.then(|| s.parse().ok()).flatten()
}

fn valid_idents(raw: &str) -> bool {
    !raw.is_empty()
        && raw
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
}

pub(crate) fn allow_loopback_feed() -> bool {
    cfg!(test)
        || (cfg!(debug_assertions)
            && std::env::var("EXEC_ALLOW_LOOPBACK_UPDATE_FEED").as_deref() == Ok("1"))
}

pub(crate) fn validate_update_url(raw: &str) -> Result<reqwest::Url, ManifestError> {
    validate_update_url_with_policy(raw, allow_loopback_feed())
}

pub(crate) fn validate_update_url_with_policy(
    raw: &str,
    loopback: bool,
) -> Result<reqwest::Url, ManifestError> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| ManifestError::InvalidUrl)?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(ManifestError::InvalidUrl);
    }
    let h = url.host_str().ok_or(ManifestError::InvalidUrl)?;
    let is_local = h == "127.0.0.1" || h.eq_ignore_ascii_case("localhost");
    match url.scheme() {
        "https" => Ok(url),
        "http" if loopback && is_local => Ok(url),
        _ => Err(ManifestError::InvalidUrl),
    }
}

pub(crate) const fn current_platform_key() -> Option<&'static str> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("darwin-aarch64")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("darwin-x86_64")
    } else {
        None
    }
}

#[derive(Debug, Clone)]
pub(crate) struct UpdateFeedConfig {
    pub manifest_url: reqwest::Url,
    pub public_key_b64: String,
}

pub(crate) fn resolve_feed_config(oss: bool) -> Result<Option<UpdateFeedConfig>, ManifestError> {
    let key = allow_loopback_feed()
        .then(|| env_str("EXEC_UPDATE_TEST_PUBLIC_KEY"))
        .flatten()
        .or_else(|| opt_str(option_env!("EXEC_UPDATE_PUBLIC_KEY")));
    let baked = oss
        .then(|| opt_str(option_env!("EXEC_OSS_UPDATE_MANIFEST_URL")))
        .flatten()
        .or_else(|| opt_str(option_env!("EXEC_UPDATE_MANIFEST_URL")));
    let override_url = allow_loopback_feed()
        .then(|| env_str("EXEC_UPDATE_MANIFEST_URL"))
        .flatten();
    let (Some(public_key_b64), Some(raw_url)) = (key, override_url.or(baked)) else {
        return Ok(None);
    };
    let manifest_url = validate_update_url(&raw_url)?;
    Ok(Some(UpdateFeedConfig {
        manifest_url,
        public_key_b64,
    }))
}

fn opt_str(v: Option<&str>) -> Option<String> {
    v.map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

fn env_str(name: &str) -> Option<String> {
    std::env::var(name).ok().and_then(|v| opt_str(Some(&v)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseManifest {
    schema_version: u32,
    version: String,
    #[serde(default)]
    pub_date: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    platforms: BTreeMap<String, PlatformAsset>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlatformAsset {
    url: String,
    sha256: String,
    size: u64,
    signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct VerifiedUpdate {
    pub version: String,
    pub pub_date: Option<String>,
    pub notes: Option<String>,
    pub url: reqwest::Url,
    pub sha256: String,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum VerifiedManifestOutcome {
    UpToDate,
    Available(VerifiedUpdate),
}

pub(crate) fn verify_manifest_bytes(
    bytes: &[u8],
    cur_ver: &str,
    plat: &str,
    pub_key: &str,
    loopback: bool,
) -> Result<VerifiedManifestOutcome, ManifestError> {
    let m: ReleaseManifest =
        serde_json::from_slice(bytes).map_err(|_| ManifestError::InvalidJson)?;
    if m.schema_version != 1 {
        return Err(ManifestError::UnsupportedSchema);
    }
    let remote = Semver::parse(&m.version).ok_or(ManifestError::InvalidVersion)?;
    let current = Semver::parse(cur_ver).ok_or(ManifestError::InvalidVersion)?;
    let entry = m
        .platforms
        .get(plat)
        .ok_or(ManifestError::MissingPlatform)?;
    if entry.size == 0 || entry.size > MAX_UPDATE_ARCHIVE_BYTES {
        return Err(ManifestError::InvalidSize);
    }
    let sha = entry.sha256.trim();
    if sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ManifestError::InvalidDigest);
    }
    let sha256 = sha.to_ascii_lowercase();
    let url = validate_update_url_with_policy(&entry.url, loopback)?;
    let key = STANDARD
        .decode(pub_key.trim())
        .ok()
        .filter(|k| k.len() == 32)
        .ok_or(ManifestError::BadSignature)?;
    let sig = STANDARD
        .decode(entry.signature.trim())
        .ok()
        .filter(|s| s.len() == 64)
        .ok_or(ManifestError::BadSignature)?;
    let version = m.version.trim().to_owned();
    let msg = format!(
        "exec-update-v1\n{version}\n{plat}\n{sha256}\n{}",
        entry.size
    );
    UnparsedPublicKey::new(&ED25519, &key)
        .verify(msg.as_bytes(), &sig)
        .map_err(|_| ManifestError::BadSignature)?;
    if !remote.is_eligible_upgrade_from(&current) {
        return Ok(VerifiedManifestOutcome::UpToDate);
    }
    let pub_date = trim_opt(m.pub_date, 128);
    let notes = trim_opt(m.notes, 8_192);
    Ok(VerifiedManifestOutcome::Available(VerifiedUpdate {
        version,
        pub_date,
        notes,
        url,
        sha256,
        size: entry.size,
    }))
}

fn trim_opt(val: Option<String>, cap: usize) -> Option<String> {
    val.and_then(|s| (!s.trim().is_empty()).then(|| s.trim().chars().take(cap).collect()))
}

pub(crate) async fn fetch_and_verify_manifest(
    client: &reqwest::Client,
    feed: &UpdateFeedConfig,
    cur_ver: &str,
    plat: &str,
    loopback: bool,
) -> Result<VerifiedManifestOutcome, &'static str> {
    let bytes = tokio::time::timeout(Duration::from_secs(20), async {
        let mut r = client
            .get(feed.manifest_url.clone())
            .send()
            .await
            .map_err(|_| "unreachable")?;
        if !r.status().is_success() {
            return Err("unreachable");
        }
        if r.content_length()
            .is_some_and(|n| n > MAX_MANIFEST_BYTES as u64)
        {
            return Err("invalid_manifest");
        }
        let mut out = Vec::new();
        while let Some(c) = r.chunk().await.map_err(|_| "unreachable")? {
            if out.len().saturating_add(c.len()) > MAX_MANIFEST_BYTES {
                return Err("invalid_manifest");
            }
            out.extend_from_slice(&c);
        }
        Ok(out)
    })
    .await
    .map_err(|_| "unreachable")??;
    verify_manifest_bytes(&bytes, cur_ver, plat, &feed.public_key_b64, loopback).map_err(|e| {
        tracing::warn!(target: "updater", reason = ?e, "update manifest refused");
        "invalid_manifest"
    })
}
