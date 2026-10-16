//! Regression coverage for version identity, portable paths, and read-only discovery.
use std::sync::mpsc;
use std::time::Duration;

use super::files::{content_dir, ArtifactGrant, Root};
use super::manifest::{read_manifest, read_versions};
use super::operations::{
    create_artifact, discard_draft, list_artifacts, open_artifact, publish_draft, restore_version,
    write_artifact_files,
};
use super::operations_write::EditRequest;
use super::test_support::{files, grant};
use exec_domain::reliability::ServiceError;

fn put(
    grant: &ArtifactGrant,
    root: Root,
    slug: &str,
    pairs: &[(&str, &str)],
    deletes: &[String],
) -> Result<super::manifest::ArtifactVersionRecord, ServiceError> {
    write_artifact_files(
        grant,
        root,
        slug,
        &EditRequest {
            writes: &files(pairs),
            deletes,
            summary: None,
            title: None,
        },
    )
}

#[test]
fn normalized_and_filesystem_aliases_fail_before_committing() {
    for pair in [
        [" index.html", "index.html"],
        ["assets//x", "assets/x"],
        ["Page.html", "page.html"],
        ["caf\u{e9}.html", "cafe\u{301}.html"],
    ] {
        let (worktree, grant) = grant("alias-write");
        let source = create_artifact(&grant, Root::Saved, "Aliases").unwrap();
        let result = put(
            &grant,
            Root::Saved,
            &source.slug,
            &[(pair[0], "A"), (pair[1], "B")],
            &[],
        );
        let opened = open_artifact(&grant, Root::Saved, &source.slug, None, None).unwrap();
        assert!(result.is_err(), "aliases were accepted: {pair:?}");
        assert_eq!(opened.current_version, 0);
        assert!(opened.files.is_empty());
        let history = worktree.join(".exec/artifacts").join(&source.slug);
        assert!(read_versions(&history).unwrap().versions.is_empty());
        std::fs::remove_dir_all(worktree).unwrap();
    }
}

#[test]
fn writes_cannot_alias_existing_tracked_files_or_directory_names() {
    for (before, after) in [
        ("Page.html", "page.html"),
        ("Assets/first.js", "assets/next.js"),
        ("caf\u{e9}/first.js", "cafe\u{301}/next.js"),
    ] {
        let (worktree, grant) = grant("existing-alias");
        let source = create_artifact(&grant, Root::Saved, "Aliases").unwrap();
        put(
            &grant,
            Root::Saved,
            &source.slug,
            &[(before, "original")],
            &[],
        )
        .unwrap();
        assert!(put(
            &grant,
            Root::Saved,
            &source.slug,
            &[(after, "replacement")],
            &[]
        )
        .is_err());
        let opened = open_artifact(&grant, Root::Saved, &source.slug, None, None).unwrap();
        assert_eq!(opened.current_version, 1);
        assert_eq!(opened.files, [before]);
        assert_eq!(
            std::fs::read_to_string(worktree.join("artifacts").join(&source.slug).join(before))
                .unwrap(),
            "original"
        );
        std::fs::remove_dir_all(worktree).unwrap();
    }
}

#[test]
fn restoring_a_version_uses_its_recorded_entry_page() {
    let (worktree, grant) = grant("restore-entry");
    let source = create_artifact(&grant, Root::Saved, "Two pages").unwrap();
    let v1 = put(
        &grant,
        Root::Saved,
        &source.slug,
        &[("a.html", "A"), ("b.html", "B")],
        &[],
    )
    .unwrap();
    assert_eq!(v1.entry, "a.html");
    put(
        &grant,
        Root::Saved,
        &source.slug,
        &[],
        &["a.html".to_owned()],
    )
    .unwrap();
    let v3 = put(
        &grant,
        Root::Saved,
        &source.slug,
        &[("a.html", "A again")],
        &[],
    )
    .unwrap();
    assert_eq!(v3.entry, "b.html");
    let restored = restore_version(&grant, Root::Saved, &source.slug, "v1").unwrap();
    assert_eq!(restored.entry, v1.entry);
    assert_eq!(
        open_artifact(&grant, Root::Saved, &source.slug, None, None)
            .unwrap()
            .entry
            .as_deref(),
        Some("a.html")
    );
    std::fs::remove_dir_all(worktree).unwrap();
}

#[test]
fn restoring_a_version_without_html_keeps_no_entry_page() {
    let (worktree, grant) = grant("restore-no-html");
    let source = create_artifact(&grant, Root::Saved, "Data").unwrap();
    put(
        &grant,
        Root::Saved,
        &source.slug,
        &[("data.json", "{}")],
        &[],
    )
    .unwrap();
    put(
        &grant,
        Root::Saved,
        &source.slug,
        &[("index.html", "page")],
        &[],
    )
    .unwrap();
    restore_version(&grant, Root::Saved, &source.slug, "v1").unwrap();
    let opened = open_artifact(&grant, Root::Saved, &source.slug, None, None).unwrap();
    assert!(opened.entry.is_none());
    assert_eq!(opened.files, ["data.json"]);
    std::fs::remove_dir_all(worktree).unwrap();
}

#[test]
fn listing_and_opening_drafts_do_not_install_ignore_rules() {
    let (worktree, grant) = grant("readonly-draft");
    let source = create_artifact(&grant, Root::Drafts, "Draft").unwrap();
    let ignore = worktree.join(".exec/.gitignore");
    std::fs::write(&ignore, "# keep exactly this\n").unwrap();
    assert_eq!(list_artifacts(&grant, Root::Drafts).unwrap().len(), 1);
    open_artifact(&grant, Root::Drafts, &source.slug, None, None).unwrap();
    assert_eq!(
        std::fs::read_to_string(&ignore).unwrap(),
        "# keep exactly this\n"
    );
    std::fs::remove_file(&ignore).unwrap();
    list_artifacts(&grant, Root::Drafts).unwrap();
    assert!(!ignore.exists(), "listing created ignore configuration");
    std::fs::remove_dir_all(worktree).unwrap();
}

fn replacement_race(discard: bool) {
    let (worktree, grant) = grant("replacement-identity");
    let old = create_artifact(&grant, Root::Drafts, "Reused title").unwrap();
    put(
        &grant,
        Root::Drafts,
        &old.slug,
        &[("index.html", "old")],
        &[],
    )
    .unwrap();
    let key = content_dir(&grant, Root::Drafts, &old.slug).unwrap();
    let (captured_tx, captured_rx) = mpsc::sync_channel(1);
    let (resume_tx, resume_rx) = mpsc::sync_channel(1);
    let (worker_grant, worker_slug) = (grant.clone(), old.slug.clone());
    let pending = std::thread::spawn(move || {
        super::lock::before_next_lock(key, move || {
            captured_tx.send(()).unwrap();
            resume_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        });
        if discard {
            discard_draft(&worker_grant, &worker_slug)
        } else {
            put(
                &worker_grant,
                Root::Drafts,
                &worker_slug,
                &[("index.html", "stale edit")],
                &[],
            )
            .map(|_| ())
        }
    });
    captured_rx.recv_timeout(Duration::from_secs(10)).unwrap();
    let saved = publish_draft(&grant, &old.slug, None).unwrap();
    assert_eq!(saved.artifact_id, old.artifact_id);
    let replacement = create_artifact(&grant, Root::Drafts, "Reused title").unwrap();
    assert_eq!(replacement.slug, old.slug);
    assert_ne!(replacement.artifact_id, old.artifact_id);
    resume_tx.send(()).unwrap();
    let result = pending.join().unwrap();
    let content =
        content_dir(&grant, Root::Drafts, &replacement.slug).expect("replacement was deleted");
    let manifest = read_manifest(&content).unwrap();
    assert!(result.is_err(), "a stale request was accepted");
    assert_eq!(manifest.id, replacement.artifact_id);
    assert!(
        manifest.files.is_empty(),
        "stale write changed the replacement"
    );
    std::fs::remove_dir_all(worktree).unwrap();
}

#[test]
fn a_pending_write_cannot_affect_a_reused_draft_folder() {
    replacement_race(false);
}

#[test]
fn a_pending_discard_cannot_affect_a_reused_draft_folder() {
    replacement_race(true);
}
