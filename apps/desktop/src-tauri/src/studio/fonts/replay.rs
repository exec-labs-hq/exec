//! Re-verifies remembered faces so an unchanged source never has to be read or normalized again.
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use ttf_parser::Face;

use super::{scan::face_names, sfnt};
use crate::studio::{checked_file::CheckedFile, exchange_marker};

/// At most this many faces (each at most `sfnt::MAX_FACE_BYTES`) are in memory at once.
const MAX_WORKERS: usize = 4;

/// A remembered face: cache file, family, style.
pub(super) type Remembered<'a> = (&'a str, &'a str, &'a str);

/// Returns the faces whose cached file is intact and still carries the remembered names,
/// plus the bytes verified. Anything not returned must be rebuilt from its source.
pub(super) fn verify<'a>(
    directory: &Path,
    faces: BTreeSet<Remembered<'a>>,
) -> (BTreeSet<Remembered<'a>>, u64) {
    let faces: Vec<_> = faces.into_iter().collect();
    let next = AtomicUsize::new(0);
    let workers = std::thread::available_parallelism()
        .map_or(1, |count| count.get())
        .clamp(1, MAX_WORKERS)
        .min(faces.len().max(1));
    let work = || {
        let mut passed = Vec::new();
        while let Some(face) = faces.get(next.fetch_add(1, Ordering::Relaxed)) {
            if let Some(bytes) = verify_one(directory, *face) {
                passed.push((*face, bytes));
            }
        }
        passed
    };
    let passed = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers)
            .filter_map(|_| std::thread::Builder::new().spawn_scoped(scope, work).ok())
            .collect();
        // A worker that failed to start or panicked only leaves its faces unverified.
        handles
            .into_iter()
            .flat_map(|handle| handle.join().unwrap_or_default())
            .collect::<Vec<_>>()
    });
    let bytes = passed.iter().map(|(_, bytes)| *bytes as u64).sum();
    (passed.into_iter().map(|(face, _)| face).collect(), bytes)
}

fn verify_one(directory: &Path, (file, family, style): Remembered<'_>) -> Option<usize> {
    let cached = CheckedFile::open(directory, Path::new(file), sfnt::MAX_FACE_BYTES, None).ok()?;
    let bytes = cached.read(sfnt::MAX_FACE_BYTES).ok()?;
    if exchange_marker::digest(&bytes) != file.strip_suffix(".sfnt")? {
        return None;
    }
    let face = Face::parse(&bytes, 0).ok()?;
    (face_names(&face)? == (family.to_owned(), style.to_owned())).then_some(bytes.len())
}
