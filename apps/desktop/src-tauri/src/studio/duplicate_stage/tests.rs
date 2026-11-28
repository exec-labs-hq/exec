//! Filesystem primitive proofs; accepted-ticket coordinator tests remain separate.
use std::fs;

use super::fixture::Fixture;
use super::*;

#[test]
fn revocation_removes_only_the_lease_and_preserves_staged_files() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    fs::write(
        stage.directory().join("canvas.json"),
        b"private staged manifest",
    )
    .unwrap();
    stage.revoke().unwrap();
    assert!(!stage.directory().join(LEASE).exists());
    assert!(stage.directory().is_dir());
    assert_eq!(
        fs::read(stage.directory().join("canvas.json")).unwrap(),
        b"private staged manifest"
    );
    stage.revoke().unwrap();
    stage.cleanup_after_settlement().unwrap();
    assert!(!stage.directory().exists());
}

#[test]
fn package_publication_never_overwrites_or_leaves_the_lease_in_the_folder() {
    let fixture = Fixture::new();
    let parent = fixture.root.join("Downloads");
    fs::create_dir(&parent).unwrap();

    let stage = DuplicateStage::create_for_package(parent.clone()).unwrap();
    fs::write(stage.directory().join("canvas.json"), b"first cut").unwrap();
    assert!(stage.publish_package("../outside.exec-motion").is_err());
    assert!(stage.publish_package("film").is_err());
    let output = stage.publish_package("film.exec-motion").unwrap();
    assert_eq!(output, parent.join("film.exec-motion"));
    assert_eq!(fs::read(output.join("canvas.json")).unwrap(), b"first cut");
    assert!(!output.join(LEASE).exists());

    let retry = DuplicateStage::create_for_package(parent).unwrap();
    fs::write(retry.directory().join("canvas.json"), b"second cut").unwrap();
    assert_eq!(
        retry.publish_package("film.exec-motion").unwrap_err().code,
        "name_taken"
    );
    retry.cleanup_after_settlement().unwrap();
    assert_eq!(fs::read(output.join("canvas.json")).unwrap(), b"first cut");
}

#[test]
fn publication_cannot_replace_an_existing_canvas() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    let destination = fixture.root.join("canvases").join("canvas");
    fs::create_dir(&destination).unwrap();
    fs::write(destination.join("canvas.json"), b"existing canvas").unwrap();
    fs::write(stage.directory().join("canvas.json"), b"new canvas").unwrap();
    let identity = Identity::of(&destination.symlink_metadata().unwrap()).unwrap();
    assert_eq!(stage.publish("canvas").unwrap_err().code, "name_taken");
    assert_eq!(
        fs::read(destination.join("canvas.json")).unwrap(),
        b"existing canvas"
    );
    assert_eq!(
        Identity::of(&destination.symlink_metadata().unwrap()).unwrap(),
        identity
    );
    assert_eq!(
        fs::read(stage.directory().join("canvas.json")).unwrap(),
        b"new canvas"
    );
    stage.cleanup_after_settlement().unwrap();
    assert_eq!(
        fs::read(destination.join("canvas.json")).unwrap(),
        b"existing canvas"
    );
}

#[test]
fn successful_publication_preserves_stage_identity_and_removes_the_marker() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    fs::write(stage.directory().join("canvas.json"), b"new canvas").unwrap();
    let identity = Identity::of(&stage.directory().symlink_metadata().unwrap()).unwrap();
    let destination = stage.publish("new-canvas").unwrap();
    assert!(!stage.directory().exists());
    assert!(!destination.join(LEASE).exists());
    assert_eq!(
        fs::read(destination.join("canvas.json")).unwrap(),
        b"new canvas"
    );
    assert_eq!(
        Identity::of(&destination.symlink_metadata().unwrap()).unwrap(),
        identity
    );
    assert!(stage.cleanup_after_settlement().is_err());
    assert!(destination.is_dir());
}

#[test]
fn replacement_marker_is_preserved_on_revocation_and_publication_refusal() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    let replacement = stage.directory().join("replacement");
    let other_token = uuid::Uuid::new_v4().to_string();
    fs::write(&replacement, other_token.as_bytes()).unwrap();
    fs::rename(replacement, stage.directory().join(LEASE)).unwrap();
    assert!(stage.revoke().is_err());
    assert!(stage.publish("new-canvas").is_err());
    assert_eq!(
        fs::read(stage.directory().join(LEASE)).unwrap(),
        other_token.as_bytes()
    );
    assert!(!fixture.root.join("canvases/new-canvas").exists());
}

#[test]
fn a_changed_owned_lease_refuses_publication_but_allows_exact_inode_revocation() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    let lease = stage.directory().join(LEASE);
    let identity = Identity::of(&lease.symlink_metadata().unwrap()).unwrap();
    fs::write(&lease, b"a different lease payload").unwrap();
    assert_eq!(
        Identity::of(&lease.symlink_metadata().unwrap()).unwrap(),
        identity
    );
    assert!(stage.publish("new-canvas").is_err());
    assert!(lease.exists());
    stage.revoke().unwrap();
    assert!(!lease.exists());
    assert!(stage.directory().is_dir());
}

#[cfg(unix)]
#[test]
fn replacement_symlink_never_deletes_or_changes_its_target() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    let outside = fixture.root.join("outside.txt");
    fs::write(&outside, b"keep this data").unwrap();
    fs::remove_file(stage.directory().join(LEASE)).unwrap();
    std::os::unix::fs::symlink(&outside, stage.directory().join(LEASE)).unwrap();
    assert!(stage.revoke().is_err());
    assert!(stage.publish("new-canvas").is_err());
    assert_eq!(fs::read(&outside).unwrap(), b"keep this data");
    stage.cleanup_after_settlement().unwrap();
    assert_eq!(fs::read(&outside).unwrap(), b"keep this data");
}

#[test]
fn replaced_stage_directory_does_not_grant_cleanup_for_the_replacement() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    let renamed = stage.directory().with_extension("old");
    fs::rename(stage.directory(), &renamed).unwrap();
    fs::create_dir(stage.directory()).unwrap();
    fs::write(stage.directory().join("unrelated.txt"), b"preserve").unwrap();
    assert!(stage.cleanup_after_settlement().is_err());
    assert!(stage.revoke().is_err());
    assert!(stage.publish("new-canvas").is_err());
    assert_eq!(
        fs::read(stage.directory().join("unrelated.txt")).unwrap(),
        b"preserve"
    );
}

#[test]
fn replacing_a_checked_ancestor_cannot_grant_publication_or_cleanup() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    let canvases = fixture.root.join("canvases");
    let moved = fixture.root.join("original-canvases");
    fs::rename(&canvases, &moved).unwrap();
    fs::create_dir(&canvases).unwrap();
    fs::create_dir(stage.directory()).unwrap();
    fs::write(
        stage.directory().join("unrelated.txt"),
        b"preserve new ancestor",
    )
    .unwrap();
    assert!(stage.verify().is_err());
    assert!(stage.revoke().is_err());
    assert!(stage.publish("new-canvas").is_err());
    assert!(stage.cleanup_after_settlement().is_err());
    assert_eq!(
        fs::read(stage.directory().join("unrelated.txt")).unwrap(),
        b"preserve new ancestor"
    );
    assert!(moved
        .join(stage.directory().file_name().unwrap())
        .join(LEASE)
        .exists());
}

#[test]
fn an_invalid_slug_cannot_escape_or_destroy_the_private_stage() {
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    for slug in [
        "../outside",
        "",
        "nested/canvas",
        "-canvas",
        "canvas-",
        "Canvas",
    ] {
        assert!(stage.publish(slug).is_err());
        assert!(stage.directory().join(LEASE).exists());
    }
    assert!(!fixture.root.join("outside").exists());
}

#[cfg(unix)]
#[test]
fn the_private_stage_and_lease_have_exact_owner_only_permissions() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = Fixture::new();
    let stage = DuplicateStage::create(&fixture.grant).unwrap();
    assert_eq!(
        stage
            .directory()
            .symlink_metadata()
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o700
    );
    assert_eq!(
        stage
            .directory()
            .join(LEASE)
            .symlink_metadata()
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    assert_eq!(
        fs::read(stage.directory().join(LEASE)).unwrap(),
        stage.token.as_bytes()
    );
}
