//! Exact admitted-file capacity and bounded positional-read controls.
use super::read_with;
use crate::studio::checked_file::CheckedFile;
use std::fs::{File, OpenOptions};
use std::io::{self, Seek, Write};
use std::os::unix::fs::{DirBuilderExt, FileExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

const CHUNK: usize = 64 * 1024;
const BYTE: u8 = 83;

struct Fixture {
    root: PathBuf,
    bytes: usize,
}

impl Fixture {
    fn new(bytes: usize) -> Self {
        let root =
            std::env::temp_dir().join(format!("exec-checked-allocation-{}", uuid::Uuid::new_v4()));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&root)
            .unwrap();
        let fixture = Self {
            root: root.canonicalize().unwrap(),
            bytes,
        };
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(fixture.path())
            .unwrap();
        let chunk = [BYTE; CHUNK];
        for _ in 0..bytes / CHUNK {
            file.write_all(&chunk).unwrap();
        }
        file.write_all(&chunk[..bytes % CHUNK]).unwrap();
        file.sync_all().unwrap();
        fixture
    }

    fn path(&self) -> PathBuf {
        self.root.join("data")
    }

    fn finish(&self) {
        std::fs::remove_dir_all(&self.root).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if self.root.exists() {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
}

#[test]
fn large_admitted_files_keep_only_the_admitted_bytes_plus_one_capacity() {
    let face = 3 * 1024 * 1024 + 123;
    let source = 10 * 1024 * 1024 + 123;
    let mut observations = Vec::new();
    for (size, limit, expected) in [
        (face, 8 * 1024 * 1024, Some(face)),
        (source, 64 * 1024 * 1024, None),
    ] {
        let fixture = Fixture::new(size);
        let checked = CheckedFile::open(&fixture.root, Path::new("data"), limit, expected).unwrap();
        let bytes = checked.read(limit).unwrap();
        let observed = (
            bytes.len(),
            bytes.capacity(),
            bytes.iter().all(|byte| *byte == BYTE),
        );
        checked.verify().unwrap();
        drop(bytes);
        drop(checked);
        fixture.finish();
        eprintln!(
            "EXEC_CHECKED_READ_ALLOCATION {{\"admitted\":{size},\"returned\":{},\"capacity\":{}}}",
            observed.0, observed.1
        );
        observations.push((size, observed));
    }
    for (size, observed) in observations {
        assert_eq!(observed.0, size);
        assert!(observed.2);
        assert_eq!(observed.1, size + 1);
    }
}

#[test]
fn real_positional_reads_keep_chunk_and_growth_bounds_without_consuming_cursor() {
    let fixture = Fixture::new(3 * CHUNK + 123);
    let mut file = File::open(fixture.path()).unwrap();
    file.seek(io::SeekFrom::Start(17)).unwrap();
    let maximum = fixture.bytes + 1;
    let mut consumed = 0;
    let mut attempts = 0;
    let bytes = read_with(fixture.bytes as u64, |buffer, offset| {
        assert!(!buffer.is_empty() && buffer.len() <= CHUNK);
        assert!(offset + buffer.len() as u64 <= maximum as u64);
        let count = file.read_at(buffer, offset)?;
        consumed += count;
        attempts += 1;
        Ok(count)
    })
    .unwrap();
    let correct = bytes.iter().all(|byte| *byte == BYTE);
    let cursor = file.stream_position().unwrap();
    drop(bytes);
    drop(file);
    fixture.finish();
    assert_eq!(consumed, fixture.bytes);
    assert!(attempts > 3);
    assert!(correct);
    assert_eq!(cursor, 17);
}

#[test]
fn actual_short_reads_and_finite_interruptions_preserve_exact_bytes() {
    let fixture = Fixture::new(257);
    let file = File::open(fixture.path()).unwrap();
    let mut interrupted = 0;
    let bytes = read_with(257, |buffer, offset| {
        if interrupted < 7 {
            interrupted += 1;
            return Err(io::Error::from(io::ErrorKind::Interrupted));
        }
        let length = buffer.len().min(7);
        file.read_at(&mut buffer[..length], offset)
    })
    .unwrap();
    let observed = (bytes.len(), bytes.iter().all(|byte| *byte == BYTE));
    drop(bytes);
    drop(file);
    fixture.finish();
    assert_eq!(interrupted, 7);
    assert_eq!(observed, (257, true));
}

#[test]
fn actual_size_admission_and_changed_stamp_still_refuse() {
    let fixture = Fixture::new(37);
    let too_large = CheckedFile::open(&fixture.root, Path::new("data"), 36, None).is_err();
    let mismatch = CheckedFile::open(&fixture.root, Path::new("data"), 64, Some(36)).is_err();
    let admitted = CheckedFile::open(&fixture.root, Path::new("data"), 64, Some(37)).unwrap();
    let mut writer = OpenOptions::new()
        .append(true)
        .open(fixture.path())
        .unwrap();
    writer.write_all(&[BYTE]).unwrap();
    writer.sync_all().unwrap();
    drop(writer);
    let changed = admitted.read(64).is_err();
    drop(admitted);
    fixture.finish();
    assert!(too_large);
    assert!(mismatch);
    assert!(changed);
}

#[test]
fn overlarge_admission_and_impossible_read_counts_still_refuse() {
    let mut reads = 0;
    assert!(read_with(u64::MAX, |_, _| {
        reads += 1;
        Ok(0)
    })
    .is_err());
    assert_eq!(reads, 0);
    assert!(read_with(4, |buffer, _| Ok(buffer.len() + 1)).is_err());
    assert!(read_with(4, |_, _| Ok(0)).is_err());
    assert!(read_with(0, |_, _| Ok(0)).unwrap().is_empty());
}
