//! Opt-in diagnostic of the actual scanner, not a Canvas first-flush benchmark.
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde_json::{json, Value};

use super::super::scan_phase_observation::{self as phase_work, thread_cpu_ns};
use super::{scan, sfnt, ScannedFonts};

const REPORT_PREFIX: &str = "FONT_SCAN_DIAGNOSTIC=";

struct TempCache(PathBuf);

impl TempCache {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("exec-font-profile-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).expect("profile directory must be created");
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))
            .expect("profile directory must be private");
        Self(path.canonicalize().expect("profile directory must resolve"))
    }
}

impl Drop for TempCache {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
#[ignore = "Opt-in real system-font diagnostic; excluded from functional verification"]
fn actual_system_font_scan_profile() {
    let cache = TempCache::new();
    let (fresh, fresh_report) = profile_scan(&cache.0);
    let (warm, warm_report) = profile_scan(&cache.0);
    assert!(
        fresh.files.len() == warm.files.len()
            && fresh.files.iter().zip(&warm.files).all(|(before, after)| {
                before.family == after.family
                    && before.style == after.style
                    && before.file == after.file
            }),
        "both scans must preserve canonical face metadata"
    );
    assert!(
        fresh
            .files
            .iter()
            .zip(&warm.files)
            .all(|(before, after)| before.id != after.id),
        "each scan must mint fresh opaque font ids"
    );
    for field in [
        "families",
        "logicalNormalizedBytes",
        "physicalCacheFiles",
        "physicalCacheBytes",
    ] {
        assert!(
            fresh_report[field] == warm_report[field],
            "warm scan must reuse the same physical faces"
        );
    }
    let report = json!({
        "diagnostic": "actual-system-font-scan",
        "protocol": 3,
        "workTimingsDisjoint": true,
        "workTimingsEnclosedByScanTotal": true,
        "build": if cfg!(debug_assertions) { "test-debug" } else { "test-optimized" },
        "sourcePageCacheControlled": false,
        "secondPhaseFollowsFirstInProcess": true,
        "scanCalls": 2,
        "phases": { "freshNormalizedCache": fresh_report, "warmNormalizedCache": warm_report },
        "canonicalFaceMetadataStable": true,
        "freshOpaqueFontIds": true,
        "knownTransientBounds": {
            "sourcePayloadCeilingBytes": sfnt::MAX_SOURCE_BYTES,
            "normalizedFacePayloadCeilingBytes": sfnt::MAX_FACE_BYTES,
            "verificationPayloadCeilingBytes": sfnt::MAX_FACE_BYTES,
            "simultaneousValidPayloadCeilingBytes": sfnt::MAX_SOURCE_BYTES + 2 * sfnt::MAX_FACE_BYTES,
            "measuresPeakAllocationOrRss": false,
            "excludes": "Vec spare capacity and resize overlap, stacks, metadata, allocator retention, process RSS"
        }
    });
    let encoded = serde_json::to_string(&report).expect("numeric scanner report must serialize");
    assert!(
        encoded.len() <= 16 * 1024,
        "scanner report must remain bounded"
    );
    println!("{REPORT_PREFIX}{encoded}");
}

fn profile_scan(cache: &Path) -> (ScannedFonts, Value) {
    let cpu_started = thread_cpu_ns();
    let started = Instant::now();
    let (scanned, work) = phase_work::observe(|| {
        scan(cache).unwrap_or_else(|_| panic!("actual system-font scan must complete"))
    });
    let wall_ns = started.elapsed().as_nanos();
    let cpu_ns = thread_cpu_ns()
        .zip(cpu_started)
        .and_then(|(end, begin)| end.checked_sub(begin));
    let work = work.json();
    let unattributed_wall_ns = wall_ns
        .checked_sub(u128::from(work["phaseWallNs"].as_u64().unwrap()))
        .expect("disjoint scanner timings must remain inside the whole scan");
    let unattributed_cpu_ns =
        cpu_ns
            .zip(work["phaseThreadCpuNs"].as_u64())
            .map(|(total, phases)| {
                total
                    .checked_sub(phases)
                    .expect("disjoint scanner CPU timings must remain inside the whole scan")
            });
    let normalized_bytes: u64 = scanned
        .files
        .iter()
        .map(|face| {
            std::fs::metadata(scanned.directory.join(&face.file))
                .expect("normalized face must remain owned")
                .len()
        })
        .sum();
    let mut cache_files = 0;
    let mut cache_bytes = 0;
    for entry in std::fs::read_dir(&scanned.directory).expect("profile cache must be readable") {
        let metadata = entry
            .expect("cache entry must be readable")
            .metadata()
            .expect("cache metadata must be readable");
        assert!(
            metadata.is_file(),
            "profile cache must contain ordinary files"
        );
        cache_files += 1;
        cache_bytes += metadata.len();
    }
    let report = json!({
        "scanWallNs": wall_ns,
        "scanThreadCpuNs": cpu_ns,
        "work": work,
        "unattributedWallNs": unattributed_wall_ns,
        "unattributedThreadCpuNs": unattributed_cpu_ns,
        "acceptedFaces": scanned.files.len(),
        "families": scanned.families.as_array().expect("families must be an array").len(),
        "logicalNormalizedBytes": normalized_bytes,
        "physicalCacheFiles": cache_files,
        "physicalCacheBytes": cache_bytes
    });
    (scanned, report)
}

#[path = "scan_phase_tests.rs"]
mod phase_tests;
