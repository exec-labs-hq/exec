use std::collections::BTreeSet;
use std::panic::{catch_unwind, AssertUnwindSafe};

use sha2::{Digest, Sha256};

use super::TempCache;
use crate::studio::fonts::scan_phase_observation::{self as work, Counter, Phase, Timer};

const FONT: &[u8] =
    include_bytes!("../../../../../../packages/studio/test/fixtures/fonts/InterVariable-Latin.ttf");
const CANONICAL_SHA256: &str = "a050e9becd76e7a35e78035486c6bd195c559c52a1c7dc67cf75f89d5cffe1ed";

#[test]
fn actual_bundled_scans_record_source_parses_and_fresh_warm_cache_work() {
    let sources = TempCache::new();
    let cache = TempCache::new();
    let valid = sources.0.join("a.ttf");
    let duplicate = sources.0.join("b.ttf");
    let malformed = sources.0.join("c.ttf");
    std::fs::write(&valid, FONT).unwrap();
    std::fs::write(&duplicate, FONT).unwrap();
    std::fs::write(&malformed, b"not-font").unwrap();
    let paths = BTreeSet::from([valid, duplicate, malformed]);
    let (fresh, fresh_work) =
        work::observe(|| super::super::scan_paths(&cache.0, paths.clone()).unwrap());
    assert_eq!(fresh.files.len(), 1);
    let fresh_work = fresh_work.json();
    let fresh_counts = &fresh_work["counts"];
    assert_eq!(fresh_counts["sourceAttempts"], 3);
    assert_eq!(fresh_counts["sourceBytes"], 2 * FONT.len() + 8);
    assert_eq!(fresh_counts["sourceParseCalls"], 4);
    assert_eq!(fresh_counts["acceptedSourceParseCalls"], 2);
    assert_eq!(fresh_counts["normalizedOutputParseCalls"], 1);
    assert_eq!(fresh_counts["duplicateStyles"], 1);
    assert_eq!(fresh_counts["acceptedFaces"], 1);
    assert_eq!(fresh_counts["createdFaces"], 1);
    assert_eq!(fresh_counts["existingFaces"], 0);
    let normalized = std::fs::read(cache.0.join(&fresh.files[0].file)).unwrap();
    assert_eq!(
        format!("{:x}", Sha256::digest(&normalized)),
        CANONICAL_SHA256
    );
    for counter in ["normalizedBytes", "createdBytes", "verifiedBytes"] {
        assert_eq!(fresh_counts[counter], normalized.len());
    }
    assert!(fresh_counts["checksumBytes"].as_u64().unwrap() > 0);
    for (phase, calls) in [
        ("collection", 0),
        ("sourceRead", 3),
        ("metadata", 3),
        ("normalize", 1),
        ("cacheKey", 1),
        ("cacheCreate", 1),
        ("cacheVerify", 1),
        ("catalog", 2),
    ] {
        assert_eq!(fresh_work["timings"][phase]["calls"], calls);
    }

    let (warm, warm_work) = work::observe(|| super::super::scan_paths(&cache.0, paths).unwrap());
    let warm_work = warm_work.json();
    let warm_counts = &warm_work["counts"];
    // Every source is unchanged, so none is reread, parsed or normalized; only the cached face is verified.
    for counter in [
        "sourceAttempts",
        "sourceBytes",
        "sourceParseCalls",
        "acceptedSourceParseCalls",
        "normalizedOutputParseCalls",
        "duplicateStyles",
        "acceptedFaces",
        "normalizedBytes",
        "checksumBytes",
        "createdFaces",
        "createdBytes",
        "existingFaces",
    ] {
        assert_eq!(warm_counts[counter], 0, "{counter}");
    }
    assert_eq!(warm_counts["verifiedBytes"], fresh_counts["verifiedBytes"]);
    assert_eq!(warm_work["timings"]["cacheVerify"]["calls"], 1);
    for phase in ["sourceRead", "metadata", "normalize", "cacheCreate"] {
        assert_eq!(warm_work["timings"][phase]["calls"], 0, "{phase}");
    }
    assert_eq!(warm.files[0].file, fresh.files[0].file);
    assert_ne!(warm.files[0].id, fresh.files[0].id);
    assert_eq!(
        std::fs::read(cache.0.join(&warm.files[0].file)).unwrap(),
        normalized
    );
    // The normalized face and the remembered-source record.
    assert_eq!(std::fs::read_dir(&cache.0).unwrap().count(), 2);
}

#[test]
fn inactive_helpers_do_not_record_or_start_observed_work() {
    work::record(Counter::SourceAttempts, 5);
    drop(Timer::begin(Phase::SourceRead));
    assert_eq!(work::count(Counter::SourceAttempts), 0);
    let (_, profile) = work::observe(|| ());
    assert_eq!(profile.json()["phaseWallNs"], 0);
    assert_eq!(profile.json()["counts"]["sourceAttempts"], 0);
}

#[test]
fn panic_settlement_and_nested_refusal_preserve_the_exact_observer_owner() {
    assert!(catch_unwind(|| work::observe(|| {
        let _timer = Timer::begin(Phase::Metadata);
        panic!("controlled scanner failure");
    }))
    .is_err());
    assert_eq!(work::count(Counter::SourceAttempts), 0);
    let (_, profile) = work::observe(|| {
        work::record(Counter::SourceAttempts, 1);
        assert!(catch_unwind(|| work::observe(|| ())).is_err());
        work::record(Counter::SourceAttempts, 1);
    });
    assert_eq!(profile.json()["counts"]["sourceAttempts"], 2);
    assert_eq!(work::count(Counter::SourceAttempts), 0);
}

#[test]
fn overlapping_phase_timers_are_refused_without_losing_the_original_scope() {
    let (_, profile) = work::observe(|| {
        let timer = Timer::begin(Phase::Metadata);
        assert!(catch_unwind(AssertUnwindSafe(|| Timer::begin(Phase::Normalize))).is_err());
        drop(timer);
    });
    assert_eq!(profile.json()["timings"]["metadata"]["calls"], 1);
    assert_eq!(profile.json()["timings"]["normalize"]["calls"], 0);
}

#[tokio::test]
async fn actual_observer_is_absent_from_an_ordinary_compilation() {
    use std::process::Stdio;
    use std::time::Duration;

    let directory = TempCache::new();
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/studio/fonts/scan_phase_observation.rs");
    let ir = directory.0.join("ordinary.ll");
    let diagnostics = directory.0.join("compiler.log");
    let mut compiler = tokio::process::Command::new("rustc")
        .args(["--edition=2021", "--crate-type=lib", "--emit=llvm-ir"])
        .arg(source)
        .arg("-o")
        .arg(&ir)
        .stdout(Stdio::null())
        .stderr(Stdio::from(std::fs::File::create(&diagnostics).unwrap()))
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let (timely, status) =
        match tokio::time::timeout(Duration::from_secs(10), compiler.wait()).await {
            Ok(status) => (true, status),
            Err(_) => {
                let _ = compiler.kill().await;
                (false, compiler.wait().await)
            }
        };
    let diagnostics = std::fs::read_to_string(diagnostics).unwrap();
    assert!(
        timely,
        "ordinary observer compilation exceeded its deadline"
    );
    assert!(
        status.unwrap().success(),
        "ordinary observer compiler: {diagnostics}"
    );
    let compiled = std::fs::read_to_string(ir).unwrap();
    for absent in [
        "Instant",
        "sourceRead",
        "normalize",
        "cacheKey",
        "cacheCreate",
        "cacheVerify",
        "sourceAttempts",
        "sourceBytes",
        "sourceParseCalls",
        "acceptedFaces",
        "acceptedSourceParseCalls",
        "normalizedOutputParseCalls",
        "duplicateStyles",
        "normalizedBytes",
        "createdFaces",
        "createdBytes",
        "existingFaces",
        "verifiedBytes",
        "checksumBytes",
        "phaseWallNs",
        "phaseThreadCpuNs",
    ] {
        assert!(
            !compiled.contains(absent),
            "ordinary observer retained {absent}"
        );
    }
}
