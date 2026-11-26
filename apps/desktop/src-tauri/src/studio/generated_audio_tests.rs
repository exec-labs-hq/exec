#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used)]

use std::{fs, os::unix::fs::symlink};

use super::*;

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let home = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("exec-audio-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&home).unwrap();
        Self(home)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

const AUDIO: &[u8] = b"audio contents are already probed by the runner";

fn media(contents: &[u8]) -> Media {
    use ring::digest::SHA1_FOR_LEGACY_USE_ONLY;
    Media {
        hash: digest(&SHA1_FOR_LEGACY_USE_ONLY, contents)
            .as_ref()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
        ext: "mp3".into(),
        mime: "audio/mpeg".into(),
        bytes: contents.len() as u64,
        width: 0,
        height: 0,
        source: "generated".into(),
        kind: Some(MediaKind::Audio),
        duration_ms: Some(800),
        fps: None,
        has_audio: Some(true),
        codec: None,
        rotation: None,
        vfr: None,
        bitrate_kbps: None,
    }
}

#[test]
fn generated_audio_library_survives_removing_the_source_project_and_restores_own_copy() {
    let home = Temp::new();
    let original = home.0.join("original");
    let target = home.0.join("target");
    fs::create_dir(&original).unwrap();
    fs::create_dir(&target).unwrap();
    let source = original.join("generated.mp3");
    fs::write(&source, AUDIO).unwrap();
    let root = home.0.join("exec");
    let scope = scope_path(&root, "alice", Some("editor-org"));
    let record = media(AUDIO);
    for kind in [AudioKind::Music, AudioKind::Voice, AudioKind::Sfx] {
        save(&scope, kind, &source, &record, || Ok(())).unwrap();
    }
    fs::remove_dir_all(original).unwrap();

    let entries = list(&scope, None).unwrap().items;
    assert_eq!(entries.len(), 3);
    assert!(entries.iter().all(|entry| entry.duration_ms == 800));
    let response = super::super::media_scheme::generated_audio_serve::read_response(
        &scope,
        &entries[0].id,
        Some("bytes=6-13"),
    )
    .unwrap();
    assert_eq!(response.status(), 206);
    assert_eq!(response.headers()["content-type"], "audio/mpeg");
    assert_eq!(
        response.headers()["content-range"].to_str().unwrap(),
        format!("bytes 6-13/{}", AUDIO.len())
    );
    assert_eq!(response.body(), &AUDIO[6..=13]);
    assert!(fs::read_dir(&target).unwrap().next().is_none());
    assert!(
        super::super::media_scheme::generated_audio_serve::read_response(
            &scope,
            &entries[0].id,
            Some("bytes=999-"),
        )
        .is_err()
    );
    assert_eq!(
        import(&scope, &entries[0].id, &target, || Ok(())).unwrap(),
        record
    );
    assert_eq!(
        fs::read(media_path(&target, &record).unwrap()).unwrap(),
        AUDIO
    );
    for other in [
        scope_path(&root, "bob", Some("editor-org")),
        scope_path(&root, "alice", Some("other-org")),
        scope_path(&root, "alice", None),
    ] {
        assert!(list(&other, None).unwrap().items.is_empty());
        assert!(
            super::super::media_scheme::generated_audio_serve::read_response(
                &other,
                &entries[0].id,
                None,
            )
            .is_err()
        );
        assert!(import(&other, &entries[0].id, &target, || Ok(())).is_err());
    }

    fs::remove_dir_all(scope).unwrap();
    assert_eq!(
        fs::read(media_path(&target, &record).unwrap()).unwrap(),
        AUDIO
    );
}

#[test]
fn generated_audio_library_paginates_newest_first_and_rejects_path_ids() {
    let home = Temp::new();
    let root = home.0.join("exec");
    let scope = scope_path(&root, "alice", None);
    let source = home.0.join("source.mp3");
    fs::write(&source, AUDIO).unwrap();
    let record = media(AUDIO);
    for _ in 0..PAGE_SIZE + 2 {
        save(&scope, AudioKind::Sfx, &source, &record, || Ok(())).unwrap();
    }
    let first = list(&scope, None).unwrap();
    let second = list(&scope, first.next_cursor.as_deref()).unwrap();
    assert_eq!(first.items.len(), PAGE_SIZE);
    assert_eq!(second.items.len(), 2);
    assert!(second.items[0].id < first.items[PAGE_SIZE - 1].id);
    assert!(second.next_cursor.is_none());
    assert!(list(&scope, Some("../source.mp3")).is_err());
    assert!(import(&scope, "../source.mp3", &home.0, || Ok(())).is_err());
}

#[test]
fn generated_audio_library_rejects_corrupt_blobs_before_publishing_or_following_symlinks() {
    let home = Temp::new();
    let source = home.0.join("source.mp3");
    fs::write(&source, AUDIO).unwrap();
    let root = home.0.join("exec");
    let scope = scope_path(&root, "alice", Some("org"));
    let record = media(AUDIO);
    save(&scope, AudioKind::Voice, &source, &record, || Ok(())).unwrap();
    let id = list(&scope, None).unwrap().items.remove(0).id;
    let blob = media_path(&scope, &record).unwrap();
    fs::write(&blob, vec![0; AUDIO.len()]).unwrap();
    let target = home.0.join("target");
    fs::create_dir(&target).unwrap();
    assert!(import(&scope, &id, &target, || Ok(())).is_err());
    assert_eq!(fs::read_dir(target.join("media")).unwrap().count(), 0);
    fs::remove_file(&blob).unwrap();
    symlink(&source, &blob).unwrap();
    assert!(list(&scope, None).unwrap().items.is_empty());
    assert!(import(&scope, &id, &target, || Ok(())).is_err());

    let foreign = scope_path(&root, "bob", None);
    symlink(&scope, &foreign).unwrap();
    assert!(import(&foreign, &id, &target, || Ok(())).is_err());
    assert!(save(&foreign, AudioKind::Voice, &source, &record, || Ok(())).is_err());
}
