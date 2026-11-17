use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};

use super::fixture::{destination, png, Fixture};
use super::*;

#[test]
fn repeat_import_keeps_the_same_immutable_inode_and_exact_png_bytes() {
    let fixture = Fixture::new();
    let first = install(&fixture.project, png(), || Ok(())).unwrap();
    let file = fixture.image(&first);
    let before = Identity::of(&file.symlink_metadata().unwrap()).unwrap();
    let second = install(&fixture.project, png(), || Ok(())).unwrap();
    assert_eq!(first.hash, second.hash);
    assert_eq!(first.bytes, png().len() as u64);
    assert_eq!(first.source, "imported");
    assert_eq!(
        (first.ext.as_str(), first.mime.as_str()),
        ("png", "image/png")
    );
    assert_eq!(
        first.width,
        u32::from_be_bytes(png()[16..20].try_into().unwrap()) as u64
    );
    assert_eq!(
        first.height,
        u32::from_be_bytes(png()[20..24].try_into().unwrap()) as u64
    );
    assert_eq!(fs::read(&file).unwrap(), png());
    assert_eq!(
        Identity::of(&file.symlink_metadata().unwrap()).unwrap(),
        before
    );
    assert_eq!(fs::read_dir(file.parent().unwrap()).unwrap().count(), 1);
}

#[test]
fn a_corrupt_existing_hash_file_is_preserved_and_never_registered() {
    let fixture = Fixture::new();
    let media = install(&fixture.project, png(), || Ok(())).unwrap();
    let file = fixture.image(&media);
    fs::write(&file, b"foreign content").unwrap();
    assert!(install(&fixture.project, png(), || Ok(())).is_err());
    assert_eq!(fs::read(file).unwrap(), b"foreign content");
    assert!(fixture.project.media.lock().unwrap().is_empty());
}

#[test]
fn cancelled_publication_cleans_only_its_owned_temporary_bytes() {
    let fixture = Fixture::new();
    let outcome = install(&fixture.project, png(), || {
        if fixture.temporary().is_some() {
            Err(errors::unavailable())
        } else {
            Ok(())
        }
    });
    assert!(outcome.is_err());
    assert!(fixture.temporary().is_none());
    assert!(!destination(&fixture).exists());
}

#[test]
fn cancellation_after_publication_preserves_the_immutable_image() {
    let fixture = Fixture::new();
    let file = destination(&fixture);
    let outcome = install(&fixture.project, png(), || {
        if file.exists() {
            Err(errors::unavailable())
        } else {
            Ok(())
        }
    });
    assert!(outcome.is_err());
    assert_eq!(fs::read(&file).unwrap(), png());
    assert!(fixture.temporary().is_none());
    assert!(fixture.project.media.lock().unwrap().is_empty());
}

#[test]
fn an_identical_destination_created_during_publication_is_reused() {
    let fixture = Fixture::new();
    let file = destination(&fixture);
    let created = AtomicBool::new(false);
    let inode = std::sync::Mutex::new(None);
    let outcome = install(&fixture.project, png(), || {
        if fixture.temporary().is_some() && !created.swap(true, Ordering::AcqRel) {
            fs::write(&file, png()).unwrap();
            *inode.lock().unwrap() = Some(Identity::of(&file.symlink_metadata().unwrap()).unwrap());
        }
        Ok(())
    })
    .unwrap();
    assert!(created.load(Ordering::Acquire));
    assert_eq!(fixture.image(&outcome), file);
    assert_eq!(fs::read(&file).unwrap(), png());
    assert_eq!(
        Some(Identity::of(&file.symlink_metadata().unwrap()).unwrap()),
        *inode.lock().unwrap()
    );
    assert!(fixture.temporary().is_none());
}

#[test]
fn a_foreign_destination_created_during_publication_is_preserved() {
    let fixture = Fixture::new();
    let file = destination(&fixture);
    let created = AtomicBool::new(false);
    let outcome = install(&fixture.project, png(), || {
        if fixture.temporary().is_some() && !created.swap(true, Ordering::AcqRel) {
            fs::write(&file, b"a concurrent foreign image").unwrap();
        }
        Ok(())
    });
    assert!(outcome.is_err());
    assert_eq!(fs::read(&file).unwrap(), b"a concurrent foreign image");
    assert!(fixture.temporary().is_none());
    assert!(fixture.project.media.lock().unwrap().is_empty());
}

#[test]
fn malformed_raster_bytes_are_refused_before_creating_media_files() {
    let fixture = Fixture::new();
    for bytes in [
        &b"not an image"[..],
        &b"\x89PNG\r\n\x1a\n"[..],
        &b"GIF89a"[..],
        &b"\xff\xd8\xff"[..],
        &b"<svg xmlns='http://www.w3.org/2000/svg'/>"[..],
    ] {
        assert!(install(&fixture.project, bytes, || Ok(())).is_err());
        assert!(!fixture.project.directory.join("media").exists());
    }
}

#[test]
fn a_selected_image_uses_its_validated_content_instead_of_its_filename() {
    let fixture = Fixture::new();
    let selected = fixture.project.directory.join("selection.txt");
    fs::write(&selected, png()).unwrap();
    let bytes = crate::studio::import_diagnostics::read_selected_for_import(&selected).unwrap();
    let media = install(&fixture.project, &bytes, || Ok(())).unwrap();
    assert_eq!(media.ext, "png");
    assert_eq!(fs::read(fixture.image(&media)).unwrap(), png());
}

#[test]
fn deleted_project_cannot_be_recreated_by_an_import_worker() {
    let fixture = Fixture::new();
    fs::remove_dir_all(&fixture.project.directory).unwrap();
    assert!(install(&fixture.project, png(), || Ok(())).is_err());
    assert!(!fixture.project.directory.exists());
}

#[cfg(unix)]
#[test]
fn native_selected_symlink_and_oversized_sources_are_refused() {
    use crate::studio::import_diagnostics::read_selected_for_import;
    use std::os::unix::fs::symlink;
    let fixture = Fixture::new();
    let source = fixture.project.directory.join("source.png");
    fs::write(&source, png()).unwrap();
    assert_eq!(read_selected_for_import(&source).unwrap(), png());
    let link = fixture.project.directory.join("link.png");
    symlink(&source, &link).unwrap();
    assert!(read_selected_for_import(&link).is_err());
    let huge = fixture.project.directory.join("huge.png");
    fs::File::create(&huge)
        .unwrap()
        .set_len(MAX_FILE_BYTES as u64 + 1)
        .unwrap();
    assert!(read_selected_for_import(&huge).is_err());
}

#[cfg(unix)]
#[test]
fn a_symlinked_media_directory_cannot_publish_into_its_target() {
    let fixture = Fixture::new();
    let outside = fixture.project.directory.join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("keep.txt"), b"preserve").unwrap();
    std::os::unix::fs::symlink(&outside, fixture.project.directory.join("media")).unwrap();
    assert!(install(&fixture.project, png(), || Ok(())).is_err());
    assert_eq!(fs::read(outside.join("keep.txt")).unwrap(), b"preserve");
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn an_existing_hash_symlink_never_changes_the_outside_file() {
    let fixture = Fixture::new();
    let file = destination(&fixture);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    let outside = fixture.project.directory.join("outside.png");
    fs::write(&outside, png()).unwrap();
    std::os::unix::fs::symlink(&outside, &file).unwrap();
    assert!(install(&fixture.project, png(), || Ok(())).is_err());
    assert!(file.symlink_metadata().unwrap().file_type().is_symlink());
    assert_eq!(fs::read(&outside).unwrap(), png());
}
