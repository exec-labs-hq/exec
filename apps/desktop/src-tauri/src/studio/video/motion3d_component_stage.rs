//! Capped `O_NOFOLLOW` bundle reads, `VERIFIED` manifest cache, and local/remote staging for `motion3d-v1`.
use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;

use super::super::motion3d_store;
use super::verify::{
    err_unavail, parse_and_verify_manifest_with, runtime_mime, sha256_hex, trusted_keys,
    verify_source, Verified, MAX_MANIFEST_BYTES, REQUIRED_FILES,
};

static VERIFIED: Mutex<Option<(PathBuf, Arc<Verified>)>> = Mutex::new(None);

fn read_regular_capped(dir: &Path, name: &str, max_bytes: usize) -> Result<Vec<u8>, ServiceError> {
    let dm = dir
        .symlink_metadata()
        .map_err(|_| err_unavail("3D component directory missing.", true))?;
    if !dm.is_dir() || dm.file_type().is_symlink() {
        return Err(err_unavail("3D component directory invalid.", false));
    }
    let path = dir.join(name);
    let pre = path
        .symlink_metadata()
        .map_err(|_| err_unavail("3D component file missing.", false))?;
    if !pre.is_file()
        || pre.file_type().is_symlink()
        || pre.len() == 0
        || pre.len() > max_bytes as u64
    {
        return Err(err_unavail("3D component file metadata invalid.", false));
    }
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file: File = opts
        .open(&path)
        .map_err(|_| err_unavail("3D component open failed.", false))?;
    let meta = file
        .metadata()
        .map_err(|_| err_unavail("3D component stat failed.", false))?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > max_bytes as u64 {
        return Err(err_unavail(
            "3D component descriptor bounds invalid.",
            false,
        ));
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| err_unavail("3D component read failed.", false))?;
    (bytes.len() == meta.len() as usize)
        .then_some(bytes)
        .ok_or_else(|| err_unavail("3D component file changed during read.", false))
}

/// Signature-checks `dir/manifest.json` once per directory; later reads reuse the cached trusted metadata.
fn verified_manifest(dir: &Path) -> Result<Arc<Verified>, ServiceError> {
    if let Some((cached, v)) = VERIFIED.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if cached == dir {
            return Ok(v.clone());
        }
    }
    let v = Arc::new(parse_and_verify_manifest_with(
        &read_regular_capped(dir, "manifest.json", MAX_MANIFEST_BYTES)?,
        &trusted_keys(),
    )?);
    *VERIFIED.lock().unwrap_or_else(|e| e.into_inner()) = Some((dir.to_owned(), v.clone()));
    Ok(v)
}

pub(in crate::studio::video) fn invalidate_cache() {
    *VERIFIED.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

fn read_checked(
    dir: &Path,
    v: &Verified,
    name: &'static str,
    max_bytes: usize,
) -> Result<Vec<u8>, ServiceError> {
    let (len, sha) = v
        .files
        .get(name)
        .ok_or_else(|| err_unavail("Missing manifest entry.", false))?;
    let bytes = read_regular_capped(dir, name, max_bytes)?;
    if bytes.len() as u64 != *len || sha256_hex(&bytes) != *sha {
        tracing::warn!(target: "studio-motion3d", file = name, "motion3d component file hash mismatch");
        return Err(err_unavail("3D component file hash mismatch.", false));
    }
    Ok(bytes)
}

/// Reads and hashes only the requested file against the cached signed manifest; `None` checks the whole bundle.
pub(in crate::studio::video) fn verify_and_extract(
    dir: &Path,
    target: Option<&str>,
) -> Result<Option<(&'static str, Vec<u8>)>, ServiceError> {
    let v = verified_manifest(dir)?;
    if let Some(t) = target {
        let &(name, cap, _) = REQUIRED_FILES
            .iter()
            .find(|(n, _, _)| *n == t)
            .ok_or_else(|| err_unavail("3D runtime file missing.", false))?;
        return Ok(Some((
            runtime_mime(name)?,
            read_checked(dir, &v, name, cap)?,
        )));
    }
    for &(name, cap, _) in &REQUIRED_FILES {
        read_checked(dir, &v, name, cap)?;
    }
    Ok(None)
}

pub(super) fn stage_from_local_dir(
    app_data_dir: &Path,
    src_dir: &Path,
    started: Instant,
) -> Result<PathBuf, ServiceError> {
    let raw = read_regular_capped(src_dir, "manifest.json", MAX_MANIFEST_BYTES)?;
    let (v, payloads) = verify_source(&raw, &trusted_keys(), |n, cap| {
        read_regular_capped(src_dir, n, cap)
    })?;
    motion3d_store::commit_bundle(app_data_dir, &raw, &v.digest, payloads, started)
}

pub(super) async fn stage_from_remote(
    app_data_dir: &Path,
    raw_url: &str,
    started: Instant,
) -> Result<PathBuf, ServiceError> {
    let base = reqwest::Url::parse(&format!("{}/", raw_url.trim().trim_end_matches('/')))
        .map_err(|_| err_unavail("Invalid 3D component feed URL.", false))?;
    let loopback = (cfg!(test) || cfg!(debug_assertions) || cfg!(feature = "isolated-release-qa"))
        && base.scheme() == "http"
        && base.host_str() == Some("127.0.0.1");
    if !base.username().is_empty()
        || base.password().is_some()
        || base.query().is_some()
        || (base.scheme() != "https" && !loopback)
    {
        return Err(err_unavail("Disallowed 3D component feed URL.", false));
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| err_unavail("HTTP client unavailable.", true))?;
    let mut fetched = BTreeMap::new();
    for (name, cap) in std::iter::once(("manifest.json", MAX_MANIFEST_BYTES))
        .chain(REQUIRED_FILES.iter().map(|&(n, c, _)| (n, c)))
    {
        let mut resp = client
            .get(
                base.join(name)
                    .map_err(|_| err_unavail("Invalid component URL.", false))?,
            )
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| err_unavail("Failed to download 3D component.", true))?;
        if resp
            .content_length()
            .is_some_and(|len| len == 0 || len > cap as u64)
        {
            return Err(err_unavail("Remote 3D component exceeds size cap.", false));
        }
        let mut out = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|_| err_unavail("Interrupted 3D component download.", true))?
        {
            if out.len() + chunk.len() > cap {
                return Err(err_unavail("Remote 3D component exceeded byte cap.", false));
            }
            out.extend_from_slice(&chunk);
        }
        if out.is_empty() {
            return Err(err_unavail("Empty 3D component asset.", false));
        }
        fetched.insert(name, out);
    }
    let raw = fetched
        .remove("manifest.json")
        .ok_or_else(|| err_unavail("Missing remote manifest.", false))?;
    let (v, payloads) = verify_source(&raw, &trusted_keys(), |n, _| {
        fetched
            .remove(n)
            .ok_or_else(|| err_unavail("Missing remote payload.", false))
    })?;
    motion3d_store::commit_bundle(app_data_dir, &raw, &v.digest, payloads, started)
}

pub(super) fn local_source_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("EXEC_MOTION3D_COMPONENT_DIR") {
        if !dir.trim().is_empty() {
            return Some(PathBuf::from(dir.trim()));
        }
    }
    let dev = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../.cache/motion3d-component/motion3d-v1");
    (cfg!(debug_assertions)
        && dev
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()))
    .then_some(dev)
}

/// Digest of the configured local source (dev rebuilds), so a rebuilt component replaces the installed one.
pub(super) fn source_digest() -> Option<String> {
    let dir = local_source_dir()?;
    parse_and_verify_manifest_with(
        &read_regular_capped(&dir, "manifest.json", MAX_MANIFEST_BYTES).ok()?,
        &trusted_keys(),
    )
    .ok()
    .map(|v| v.digest)
}

pub(super) fn warm(app_data_dir: &Path, want: Option<&str>) -> Option<PathBuf> {
    let dir = motion3d_store::current_dir(app_data_dir)?;
    let v = verified_manifest(&dir).ok()?;
    let present = REQUIRED_FILES
        .iter()
        .all(|(n, _, _)| dir.join(n).symlink_metadata().is_ok_and(|m| m.is_file()));
    (present && want.is_none_or(|d| d == v.digest)).then_some(dir)
}
