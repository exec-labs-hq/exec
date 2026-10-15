//! A repeated scan must trust only what it re-verifies, and re-read only what changed.
use super::*;
use crate::studio::fonts::scan_phase_observation::{self as phase_work, Counter};
use crate::studio::fonts::source_cache::SourceCache;

const FONT: &[u8] =
    include_bytes!("../../../../../../packages/studio/test/fixtures/fonts/InterVariable-Latin.ttf");

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("exec-font-source-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        Self {
            root: root.canonicalize().unwrap(),
        }
    }

    fn source(&self, name: &str) -> PathBuf {
        let path = self.root.join(name);
        std::fs::write(&path, FONT).unwrap();
        path
    }

    fn cache(&self) -> PathBuf {
        self.root.join("cache")
    }

    fn record(&self) -> PathBuf {
        self.cache().join("sources-v1.json")
    }

    /// Edits the remembered-source record as parsed JSON, so tests tamper with real content.
    fn edit_record(&self, edit: impl FnOnce(&mut serde_json::Value)) {
        let mut record: serde_json::Value =
            serde_json::from_slice(&std::fs::read(self.record()).unwrap()).unwrap();
        edit(&mut record);
        std::fs::write(self.record(), serde_json::to_vec(&record).unwrap()).unwrap();
    }

    /// Returns the scan result and how many source files it opened for reading.
    fn scan(&self, paths: &[&PathBuf]) -> (Result<ScannedFonts, ServiceError>, u64) {
        let paths = paths.iter().map(|path| (*path).clone()).collect();
        let (outcome, _) = phase_work::observe(|| {
            let result = scan_paths(&self.cache(), paths);
            (result, phase_work::count(Counter::SourceAttempts))
        });
        outcome
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

#[test]
fn unchanged_source_is_not_read_again_and_yields_the_same_faces() {
    let fixture = Fixture::new();
    let source = fixture.source("font.ttf");
    let (first, first_reads) = fixture.scan(&[&source]);
    let (second, second_reads) = fixture.scan(&[&source]);
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_eq!(first_reads, 1);
    assert_eq!(second_reads, 0, "an unchanged source must not be reread");
    assert_eq!(first.files.len(), 1);
    assert_eq!(second.files.len(), 1);
    assert_eq!(first.files[0].file, second.files[0].file);
    assert_eq!(first.files[0].family, second.files[0].family);
    assert_eq!(first.files[0].style, second.files[0].style);
    assert_ne!(first.files[0].id, second.files[0].id);
    assert_eq!(first.families.as_array().unwrap().len(), 1);
}

#[test]
fn rewritten_source_is_read_again() {
    let fixture = Fixture::new();
    let source = fixture.source("font.ttf");
    fixture.scan(&[&source]).0.unwrap();
    fixture.source("font.ttf");
    let (second, reads) = fixture.scan(&[&source]);
    assert_eq!(reads, 1);
    assert_eq!(second.unwrap().files.len(), 1);
}

#[test]
fn unchanged_duplicate_styles_are_also_replayed_without_reads() {
    let fixture = Fixture::new();
    let (first, second) = (fixture.source("a.ttf"), fixture.source("b.ttf"));
    fixture.scan(&[&first, &second]).0.unwrap();
    let (scanned, reads) = fixture.scan(&[&first, &second]);
    assert_eq!(reads, 0);
    assert_eq!(scanned.unwrap().files.len(), 1);
}

#[test]
fn a_duplicate_that_becomes_the_first_style_is_rebuilt_from_its_source() {
    let fixture = Fixture::new();
    let (first, second) = (fixture.source("a.ttf"), fixture.source("b.ttf"));
    fixture.scan(&[&first, &second]).0.unwrap();
    let (scanned, reads) = fixture.scan(&[&second]);
    assert_eq!(reads, 1, "b.ttf was never normalized as a duplicate");
    assert_eq!(scanned.unwrap().files.len(), 1);
}

#[test]
fn removed_sources_leave_the_record() {
    let fixture = Fixture::new();
    let (first, second) = (fixture.source("a.ttf"), fixture.source("b.ttf"));
    fixture.scan(&[&first, &second]).0.unwrap();
    fixture.scan(&[&first]).0.unwrap();
    let record = SourceCache::load(&fixture.cache());
    assert!(record.get(&first).is_some());
    assert!(record.get(&second).is_none());
}

#[test]
fn unusable_records_fall_back_to_a_complete_scan() {
    for tamper in [
        |record: &mut serde_json::Value| record["version"] = 99.into(),
        |record: &mut serde_json::Value| {
            record["sources"]
                .as_object_mut()
                .unwrap()
                .values_mut()
                .for_each(|source| {
                    source["faces"][0]["file"] = "../escape.sfnt".into();
                })
        },
        |record: &mut serde_json::Value| {
            record["sources"]
                .as_object_mut()
                .unwrap()
                .values_mut()
                .for_each(|source| {
                    source["faces"][0]["family"] = "x".repeat(257).into();
                })
        },
    ] {
        let fixture = Fixture::new();
        let source = fixture.source("font.ttf");
        fixture.scan(&[&source]).0.unwrap();
        fixture.edit_record(tamper);
        let (scanned, reads) = fixture.scan(&[&source]);
        assert_eq!(reads, 1);
        assert_eq!(scanned.unwrap().files.len(), 1);
    }
    let fixture = Fixture::new();
    let source = fixture.source("font.ttf");
    fixture.scan(&[&source]).0.unwrap();
    std::fs::write(fixture.record(), b"{ not json").unwrap();
    assert_eq!(fixture.scan(&[&source]).1, 1);
}

#[test]
fn a_remembered_name_that_the_face_does_not_carry_is_not_trusted() {
    let fixture = Fixture::new();
    let source = fixture.source("font.ttf");
    let first = fixture.scan(&[&source]).0.unwrap();
    fixture.edit_record(|record| {
        record["sources"]
            .as_object_mut()
            .unwrap()
            .values_mut()
            .for_each(|source| {
                source["faces"][0]["family"] = "Forged".into();
            })
    });
    let (scanned, reads) = fixture.scan(&[&source]);
    let scanned = scanned.unwrap();
    assert_eq!(reads, 1);
    assert_eq!(scanned.files[0].family, first.files[0].family);
}

#[test]
fn a_missing_cached_face_is_rebuilt_and_a_corrupt_one_is_refused() {
    let fixture = Fixture::new();
    let source = fixture.source("font.ttf");
    let face = fixture
        .cache()
        .join(&fixture.scan(&[&source]).0.unwrap().files[0].file);
    std::fs::remove_file(&face).unwrap();
    let (rebuilt, reads) = fixture.scan(&[&source]);
    assert_eq!(reads, 1);
    assert_eq!(rebuilt.unwrap().files.len(), 1);
    assert!(face.is_file());
    std::fs::write(&face, b"corrupt").unwrap();
    assert!(fixture.scan(&[&source]).0.is_err());
    assert_eq!(std::fs::read(&face).unwrap(), b"corrupt");
}

#[cfg(unix)]
#[test]
fn a_source_replaced_by_a_symlink_is_never_trusted() {
    let fixture = Fixture::new();
    let source = fixture.source("font.ttf");
    fixture.scan(&[&source]).0.unwrap();
    let target = fixture.source("target.ttf");
    std::fs::remove_file(&source).unwrap();
    std::os::unix::fs::symlink(&target, &source).unwrap();
    let (scanned, _) = fixture.scan(&[&source]);
    assert!(scanned.unwrap().files.is_empty());
}
