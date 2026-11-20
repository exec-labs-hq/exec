//! Fail-before-fix tests for streaming media installation (`install_stream`).
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use ring::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};

use super::*;
use crate::studio::{checked_file::Identity, media_files};

struct StreamFixture {
    root: PathBuf,
    project: std::sync::Arc<Project>,
}

impl StreamFixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("studio-stream-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let canonical = root.canonicalize().unwrap();
        Self {
            root: canonical.clone(),
            project: crate::studio::test_project::project(canonical, 1),
        }
    }

    fn blob_path(&self, media: &manifest::Media) -> PathBuf {
        self.project
            .directory
            .join("media")
            .join(&media.hash[..2])
            .join(format!("{}.{}", media.hash, media.ext))
    }

    fn has_part_files(&self) -> bool {
        let media_dir = self.project.directory.join("media");
        let Ok(entries) = fs::read_dir(media_dir) else {
            return false;
        };
        entries
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().ends_with(".part"))
    }
}

impl Drop for StreamFixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn sample_png() -> &'static [u8] {
    include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/icon.png"))
}

fn video_meta(ext: &str) -> StreamMeta {
    StreamMeta {
        ext: ext.to_owned(),
        source: "imported".to_owned(),
        width: 1920,
        height: 1080,
        duration_ms: Some(5000),
        fps: Some(30.0),
        has_audio: Some(true),
        codec: Some("avc1".to_owned()),
        rotation: Some(0),
        vfr: Some(false),
        bitrate_kbps: Some(8000),
    }
}

#[test]
fn install_stream_hash_and_layout_match_install_as_for_same_bytes() {
    let f1 = StreamFixture::new();
    let f2 = StreamFixture::new();
    let bytes = sample_png();

    let via_bytes = media_files::install(&f1.project, bytes, || Ok(())).unwrap();
    let src = f2.root.join("sample.png");
    fs::write(&src, bytes).unwrap();
    let meta = StreamMeta {
        ext: "png".into(),
        source: "imported".into(),
        width: via_bytes.width,
        height: via_bytes.height,
        duration_ms: None,
        fps: None,
        has_audio: None,
        codec: None,
        rotation: None,
        vfr: None,
        bitrate_kbps: None,
    };
    let via_stream = install_stream(&f2.project, &src, manifest::MediaKind::Image, meta, || {
        Ok(())
    })
    .unwrap();

    assert_eq!(via_stream.hash, via_bytes.hash);
    assert_eq!(via_stream.bytes, via_bytes.bytes);
    assert_eq!(via_stream.ext, via_bytes.ext);
    assert_eq!(fs::read(f2.blob_path(&via_stream)).unwrap(), bytes);
    assert!(!f2.has_part_files());
}

#[test]
fn install_stream_checks_between_1_mib_chunks_and_hashes_incrementally() {
    let fixture = StreamFixture::new();
    let payload: Vec<u8> = (0..(2 * STREAM_CHUNK_BYTES + 12345))
        .map(|i| (i % 251) as u8)
        .collect();
    let expected_hash: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, &payload)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let src = fixture.root.join("clip.mp4");
    fs::write(&src, &payload).unwrap();

    let checks = AtomicUsize::new(0);
    let media = install_stream(
        &fixture.project,
        &src,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || {
            checks.fetch_add(1, Ordering::AcqRel);
            Ok(())
        },
    )
    .unwrap();

    assert_eq!(media.hash, expected_hash);
    assert_eq!(media.bytes, payload.len() as u64);
    assert_eq!(media.kind, Some(manifest::MediaKind::Video));
    assert!(
        checks.load(Ordering::Acquire) >= 4,
        "must check before start and between every 1 MiB chunk"
    );
    assert_eq!(fs::read(fixture.blob_path(&media)).unwrap(), payload);
    assert!(!fixture.has_part_files());
}

#[test]
fn crash_or_cancel_mid_write_leaves_no_visible_file_or_part() {
    let fixture = StreamFixture::new();
    let payload = vec![0x5Au8; 2 * STREAM_CHUNK_BYTES + 64];
    let expected_hash: String = digest(&SHA1_FOR_LEGACY_USE_ONLY, &payload)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let src = fixture.root.join("cancel.mp4");
    fs::write(&src, &payload).unwrap();

    let calls = AtomicUsize::new(0);
    let err = install_stream(
        &fixture.project,
        &src,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || {
            if calls.fetch_add(1, Ordering::AcqRel) >= 2 {
                Err(errors::unavailable())
            } else {
                Ok(())
            }
        },
    )
    .unwrap_err();
    assert_eq!(err.code, "unavailable");
    assert!(!fixture.has_part_files());
    let dest = fixture
        .project
        .directory
        .join("media")
        .join(&expected_hash[..2])
        .join(format!("{expected_hash}.mp4"));
    assert!(
        !dest.exists(),
        "mid-write failure must leave no visible file"
    );
}

#[test]
fn install_stream_enforces_hard_per_kind_cap() {
    let fixture = StreamFixture::new();
    let payload = vec![0x33u8; 4096];
    let src = fixture.root.join("overcap.m4a");
    fs::write(&src, &payload).unwrap();

    let meta = StreamMeta {
        ext: "m4a".into(),
        source: "imported".into(),
        width: 0,
        height: 0,
        duration_ms: Some(1000),
        fps: None,
        has_audio: Some(true),
        codec: Some("aac".into()),
        rotation: None,
        vfr: None,
        bitrate_kbps: Some(128),
    };
    let err = install_stream_with_cap(
        &fixture.project,
        &src,
        manifest::MediaKind::Audio,
        meta,
        2048,
        || Ok(()),
    )
    .unwrap_err();
    assert_eq!(err.code, "too_large");
    assert!(!fixture.has_part_files());
}

#[test]
fn repeat_stream_reuses_inode_and_corrupt_existing_is_preserved() {
    let fixture = StreamFixture::new();
    let src = fixture.root.join("clip.mp4");
    fs::write(&src, b"video-fixture-bytes-0123456789").unwrap();

    let first = install_stream(
        &fixture.project,
        &src,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || Ok(()),
    )
    .unwrap();
    let dest = fixture.blob_path(&first);
    let inode_before = Identity::of(&dest.symlink_metadata().unwrap()).unwrap();

    let second = install_stream(
        &fixture.project,
        &src,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || Ok(()),
    )
    .unwrap();
    assert_eq!(second.hash, first.hash);
    assert_eq!(
        Identity::of(&dest.symlink_metadata().unwrap()).unwrap(),
        inode_before
    );

    fs::write(&dest, b"corrupt-existing-bytes").unwrap();
    assert!(install_stream(
        &fixture.project,
        &src,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || Ok(()),
    )
    .is_err());
    assert_eq!(fs::read(&dest).unwrap(), b"corrupt-existing-bytes");
    assert!(!fixture.has_part_files());
}

#[cfg(unix)]
#[test]
fn symlink_source_and_symlink_media_dir_are_refused() {
    use std::os::unix::fs::symlink;
    let fixture = StreamFixture::new();
    let real = fixture.root.join("real.mp4");
    fs::write(&real, b"real-video").unwrap();
    let link = fixture.root.join("link.mp4");
    symlink(&real, &link).unwrap();

    assert!(install_stream(
        &fixture.project,
        &link,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || Ok(()),
    )
    .is_err());

    let outside = fixture.root.join("outside");
    fs::create_dir(&outside).unwrap();
    symlink(&outside, fixture.project.directory.join("media")).unwrap();
    assert!(install_stream(
        &fixture.project,
        &real,
        manifest::MediaKind::Video,
        video_meta("mp4"),
        || Ok(()),
    )
    .is_err());
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
}
