//! Reuse identical normalized faces without exposing their native cache identity.
use std::path::Path;

use exec_domain::reliability::ServiceError;
use sha2::{Digest, Sha256};

use super::sfnt;
use crate::studio::{checked_file::CheckedFile, exchange_file::OwnedFile, host::errors};

#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
use super::scan_phase_observation::{self as phase_work, Counter, Phase, Timer};

pub(super) fn publish(directory: &Path, normalized: &[u8]) -> Result<String, ServiceError> {
    if normalized.is_empty() || normalized.len() > sfnt::MAX_FACE_BYTES {
        return Err(errors::too_large());
    }
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    let key_timer = Timer::begin(Phase::CacheKey);
    let file = format!("{:x}.sfnt", Sha256::digest(normalized));
    match directory.join(&file).symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            drop(key_timer);
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            let _create_timer = Timer::begin(Phase::CacheCreate);
            // Face files persist for later scans; this capability is never reclaimed.
            OwnedFile::create(directory, Path::new(&file), normalized)?;
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            {
                phase_work::record(Counter::CreatedFaces, 1);
                phase_work::record(Counter::CreatedBytes, normalized.len() as u64);
            }
        }
        Err(_) => return Err(errors::invalid()),
        Ok(_) => {
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            drop(key_timer);
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            phase_work::record(Counter::ExistingFaces, 1);
        }
    }
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    let _verify_timer = Timer::begin(Phase::CacheVerify);
    let cached = CheckedFile::open(
        directory,
        Path::new(&file),
        sfnt::MAX_FACE_BYTES,
        Some(normalized.len()),
    )?;
    if cached.read(sfnt::MAX_FACE_BYTES)? != normalized {
        return Err(errors::invalid());
    }
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    phase_work::record(Counter::VerifiedBytes, normalized.len() as u64);
    Ok(file)
}

#[cfg(test)]
#[path = "cache_tests.rs"]
mod tests;
