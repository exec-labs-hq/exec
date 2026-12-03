//! Dynamic loopback endpoint discovery for bundled OSS Go API (`oss-api.endpoint.json`).

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const ENV_API_BASE_URL: &str = "EXEC_API_BASE_URL";
pub const ENV_OSS_API_ENDPOINT_FILE: &str = "EXEC_OSS_API_ENDPOINT_FILE";
pub const ENV_OSS_REQUIRE_MANAGED_ENDPOINT: &str = "EXEC_OSS_REQUIRE_MANAGED_ENDPOINT";
pub const ENDPOINT_FILE_NAME: &str = "oss-api.endpoint.json";
pub const DEFAULT_LOOPBACK_API_URL: &str = "http://127.0.0.1:8080";
const MAX_ENDPOINT_FILE_BYTES: u64 = 1024;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OssApiEndpointRecord {
    pub url: String,
    pub pid: u32,
    pub epoch: u64,
}

/// Resolves the endpoint file path from `EXEC_OSS_API_ENDPOINT_FILE`, an explicit
/// `data_root`, or the default macOS application data directory.
pub fn resolve_endpoint_file_path(data_root: Option<&Path>) -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os(ENV_OSS_API_ENDPOINT_FILE).filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(custom));
    }
    if let Some(root) = data_root {
        return Some(root.join(ENDPOINT_FILE_NAME));
    }
    default_macos_data_root().map(|root| root.join(ENDPOINT_FILE_NAME))
}

pub fn managed_endpoint_marker(endpoint: &Path) -> PathBuf {
    let mut marker = endpoint.as_os_str().to_os_string();
    marker.push(".managed");
    marker.into()
}

pub fn packaged_oss_requires_endpoint() -> bool {
    !cfg!(debug_assertions)
        && option_env!("EXEC_OSS_MODE").is_some_and(|value| {
            let value = value.trim();
            value.eq_ignore_ascii_case("1") || value.eq_ignore_ascii_case("true")
        })
}

pub fn managed_endpoint_required(endpoint: Option<&Path>) -> bool {
    packaged_oss_requires_endpoint()
        || (cfg!(debug_assertions)
            && std::env::var("EXEC_OSS_SUPERVISE_BACKEND").is_ok_and(|value| value.trim() == "1"))
        || endpoint.is_some_and(|path| fs::symlink_metadata(managed_endpoint_marker(path)).is_ok())
}

#[cfg(target_os = "macos")]
fn default_macos_data_root() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|h| !h.is_empty())
        .map(|h| PathBuf::from(h).join("Library/Application Support/com.exec.app"))
}

#[cfg(not(target_os = "macos"))]
fn default_macos_data_root() -> Option<PathBuf> {
    None
}

/// Resolves the effective API base URL according to precedence:
/// 1. Explicit non-empty `EXEC_API_BASE_URL`
/// 2. Validated `oss-api.endpoint.json`
/// 3. Fallback `"http://127.0.0.1:8080"`
pub fn resolve_effective_api_base_url(data_root: Option<&Path>) -> String {
    if let Ok(explicit) = std::env::var(ENV_API_BASE_URL) {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_owned();
        }
    }
    resolve_endpoint_file_path(data_root)
        .and_then(|path| read_validated_endpoint_url(&path))
        .map(|url| url.as_str().trim_end_matches('/').to_owned())
        .unwrap_or_else(|| DEFAULT_LOOPBACK_API_URL.to_owned())
}

/// Validates and parses an `oss-api.endpoint.json` file.
pub fn read_validated_endpoint(path: &Path) -> io::Result<(OssApiEndpointRecord, reqwest::Url)> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.file_type().is_file()
        || meta.len() == 0
        || meta.len() > MAX_ENDPOINT_FILE_BYTES
        || untrusted_metadata(&meta)
    {
        return Err(invalid_endpoint("untrusted endpoint metadata"));
    }
    let file = open_nofollow(path)?;
    let opened_meta = file.metadata()?;
    if !opened_meta.file_type().is_file()
        || opened_meta.len() == 0
        || opened_meta.len() > MAX_ENDPOINT_FILE_BYTES
        || !same_inode(&meta, &opened_meta)
        || untrusted_metadata(&opened_meta)
    {
        return Err(invalid_endpoint("endpoint descriptor mismatch"));
    }
    let mut bytes = Vec::with_capacity(opened_meta.len() as usize);
    file.take(MAX_ENDPOINT_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_ENDPOINT_FILE_BYTES {
        return Err(invalid_endpoint("endpoint size out of bounds"));
    }
    let record: OssApiEndpointRecord =
        serde_json::from_slice(&bytes).map_err(|_| invalid_endpoint("malformed endpoint json"))?;
    if record.pid == 0 {
        return Err(invalid_endpoint("invalid endpoint pid"));
    }
    let parsed_url = validate_loopback_endpoint_url(&record.url)
        .ok_or_else(|| invalid_endpoint("invalid endpoint url"))?;
    Ok((record, parsed_url))
}

pub fn read_validated_endpoint_url(path: &Path) -> Option<reqwest::Url> {
    read_validated_endpoint(path).ok().map(|(_, url)| url)
}

/// Strictly validates `http://127.0.0.1:<1..=65535>` with explicit port, no credentials,
/// empty/`"/"` path, and no query or fragment.
pub fn validate_loopback_endpoint_url(raw: &str) -> Option<reqwest::Url> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("http://127.0.0.1:")?;
    let port_str = rest.strip_suffix('/').unwrap_or(rest);
    if port_str.is_empty() || port_str.len() > 5 || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if port_str.starts_with('0') {
        return None;
    }
    let port: u16 = port_str.parse().ok()?;
    if port == 0 {
        return None;
    }
    let normalized = format!("http://127.0.0.1:{port}");
    let parsed = reqwest::Url::parse(&normalized).ok()?;
    if parsed.scheme() != "http"
        || parsed.host_str() != Some("127.0.0.1")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || !matches!(parsed.path(), "/" | "")
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return None;
    }
    Some(parsed)
}

fn invalid_endpoint(msg: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg)
}

#[cfg(unix)]
fn open_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

#[cfg(not(unix))]
fn open_nofollow(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

#[cfg(unix)]
fn untrusted_metadata(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    (meta.permissions().mode() & 0o077 != 0) || (meta.uid() != unsafe { libc::geteuid() })
}

#[cfg(not(unix))]
fn untrusted_metadata(_: &fs::Metadata) -> bool {
    false
}

#[cfg(unix)]
fn same_inode(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
fn same_inode(_: &fs::Metadata, _: &fs::Metadata) -> bool {
    true
}
