use std::fs;

use super::fixture::{png, Fixture};
use super::*;

#[test]
fn generated_install_records_generated_provenance_with_the_import_file_owner() {
    let fixture = Fixture::new();
    let media = install_generated(&fixture.project, png(), || Ok(())).unwrap();
    assert_eq!(media.source, "generated");
    assert_eq!(media.ext, "png");
    assert_eq!(fs::read(fixture.image(&media)).unwrap(), png());
    assert!(fixture.temporary().is_none());
}

#[test]
fn the_same_bytes_installed_both_ways_share_one_immutable_file() {
    let fixture = Fixture::new();
    let imported = install(&fixture.project, png(), || Ok(())).unwrap();
    let file = fixture.image(&imported);
    let before = Identity::of(&file.symlink_metadata().unwrap()).unwrap();
    let generated = install_generated(&fixture.project, png(), || Ok(())).unwrap();
    assert_eq!(imported.hash, generated.hash);
    assert_eq!(imported.source, "imported");
    assert_eq!(generated.source, "generated");
    assert_eq!(
        Identity::of(&file.symlink_metadata().unwrap()).unwrap(),
        before
    );
}

#[test]
fn generated_install_refuses_malformed_bytes_before_creating_media_files() {
    let fixture = Fixture::new();
    assert!(install_generated(&fixture.project, b"not an image", || Ok(())).is_err());
    assert!(!fixture.project.directory.join("media").exists());
}

#[test]
fn generated_install_stops_when_its_authority_check_fails() {
    let fixture = Fixture::new();
    let denied = install_generated(&fixture.project, png(), || Err(errors::unavailable()));
    assert!(denied.is_err());
    assert!(!fixture.project.directory.join("media").exists());
}
