//! Reads one source font file and publishes its faces into the normalized cache.
use std::path::Path;

use exec_domain::reliability::ServiceError;
use ttf_parser::Face;

use super::source_cache::{Face as Remembered, Source};
use super::{
    cache,
    scan::{face_names, Build},
    sfnt,
};
use crate::studio::checked_file::CheckedFile;

#[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
use super::scan_phase_observation::{self as phase_work, Counter, Phase, Timer};

/// `None` means the file could not be admitted or read; it is simply tried again next scan.
pub(super) fn scan_source(
    directory: &Path,
    path: &Path,
    build: &mut Build,
) -> Result<Option<Source>, ServiceError> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Ok(None);
    };
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    let source_timer = Timer::begin(Phase::SourceRead);
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    phase_work::record(Counter::SourceAttempts, 1);
    let Ok(source) = CheckedFile::open(parent, Path::new(name), sfnt::MAX_SOURCE_BYTES, None)
    else {
        return Ok(None);
    };
    let Ok(bytes) = source.read(sfnt::MAX_SOURCE_BYTES) else {
        return Ok(None);
    };
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    phase_work::record(Counter::SourceBytes, bytes.len() as u64);
    #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
    drop(source_timer);
    // `read` re-verified this stamp after reading, so it describes exactly the bytes parsed below.
    let stamp = source.stamp();
    let mut faces = Vec::new();
    let count = ttf_parser::fonts_in_collection(&bytes).unwrap_or(1);
    if count > sfnt::MAX_FACES {
        return Ok(Some(Source { stamp, faces }));
    }
    for index in 0..count {
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        let metadata_timer = Timer::begin(Phase::Metadata);
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        let source_parses_before = phase_work::count(Counter::SourceParseCalls);
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        phase_work::record(Counter::SourceParseCalls, 1);
        let Ok(face) = Face::parse(&bytes, index) else {
            continue;
        };
        let Some((family, style)) = face_names(&face) else {
            continue;
        };
        if build.has(&family, &style) {
            #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
            phase_work::record(Counter::DuplicateStyles, 1);
            faces.push(Remembered {
                family,
                style,
                file: None,
            });
            continue;
        }
        build.ensure_room(&family)?;
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        drop(metadata_timer);
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        let normalize_timer = Timer::begin(Phase::Normalize);
        let Ok(normalized) = sfnt::extract_face(&bytes, index) else {
            continue;
        };
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        drop(normalize_timer);
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        phase_work::record(Counter::NormalizedBytes, normalized.len() as u64);
        let file = cache::publish(directory, &normalized)?;
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        let _catalog_timer = Timer::begin(Phase::Catalog);
        #[cfg(all(target_os = "macos", any(test, feature = "isolated-release-qa")))]
        {
            phase_work::record(Counter::AcceptedFaces, 1);
            phase_work::record(
                Counter::AcceptedSourceParseCalls,
                phase_work::count(Counter::SourceParseCalls).saturating_sub(source_parses_before),
            );
        }
        build.push(family.clone(), style.clone(), file.clone());
        faces.push(Remembered {
            family,
            style,
            file: Some(file),
        });
    }
    Ok(Some(Source { stamp, faces }))
}
