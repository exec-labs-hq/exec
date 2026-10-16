use std::path::{Path, PathBuf};

use exec_domain::reliability::ServiceError;

use super::*;
use crate::artifacts::files::{ArtifactGrant, MAX_FILES, MAX_FILE_BYTES, MAX_VERSIONS};
use crate::artifacts::manifest::{read_manifest, write_manifest, ArtifactVersionRecord};
use crate::artifacts::operations::{create_artifact, list_artifacts, open_artifact, read_files};
use crate::artifacts::test_support::{files, grant};

fn make(name: &str) -> (PathBuf, ArtifactGrant, String) {
    let (worktree, grant) = grant(name);
    let slug = create_artifact(&grant, Root::Saved, "Dash").unwrap().slug;
    (worktree, grant, slug)
}

fn put(
    grant: &ArtifactGrant,
    slug: &str,
    pairs: &[(&str, &str)],
) -> Result<ArtifactVersionRecord, ServiceError> {
    write_artifact_files(
        grant,
        Root::Saved,
        slug,
        &EditRequest {
            writes: &files(pairs),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
}

fn live(worktree: &Path, slug: &str, name: &str) -> String {
    std::fs::read_to_string(worktree.join("artifacts").join(slug).join(name)).unwrap()
}

#[test]
fn a_bad_path_anywhere_in_the_request_writes_nothing() {
    let (worktree, grant, slug) = make("atomic");
    // `.hidden` sorts before `index.html`, so a validate-while-writing loop would have written nothing,
    // while `a.html` sorts first and would have been written before the failure.
    let result = put(
        &grant,
        &slug,
        &[("a.html", "<p>a</p>"), (".hidden", "x"), ("z.js", "z")],
    );
    assert!(result.is_err());
    assert!(!worktree
        .join("artifacts")
        .join(&slug)
        .join("a.html")
        .exists());
    let opened = open_artifact(&grant, Root::Saved, &slug, None, None).unwrap();
    assert_eq!((opened.current_version, opened.versions.len()), (0, 0));
}

#[test]
fn delete_and_restore_round_trip_without_rewriting_history() {
    let (worktree, grant, slug) = make("restore");
    put(&grant, &slug, &[("index.html", "one"), ("extra.js", "x")]).unwrap();
    let deletes = ["extra.js".to_owned()];
    let v2 = write_artifact_files(
        &grant,
        Root::Saved,
        &slug,
        &EditRequest {
            writes: &files(&[("index.html", "two")]),
            deletes: &deletes,
            summary: None,
            title: None,
        },
    )
    .unwrap();
    assert_eq!(v2.files, vec!["index.html"]);
    assert!(!worktree
        .join("artifacts")
        .join(&slug)
        .join("extra.js")
        .exists());

    let v3 = restore_version(&grant, Root::Saved, &slug, "v1").unwrap();
    assert_eq!(
        (v3.id.as_str(), v3.summary[0].as_str()),
        ("v3", "Restored version 1")
    );
    assert_eq!(live(&worktree, &slug, "index.html"), "one");
    assert_eq!(live(&worktree, &slug, "extra.js"), "x");
    let old = read_files(
        &grant,
        Root::Saved,
        &slug,
        Some("v2"),
        &["index.html".into()],
        100,
    )
    .unwrap();
    assert_eq!(old[0].content, "two");

    assert!(restore_version(&grant, Root::Saved, &slug, "v99").is_err());
    let missing = ["nope.js".to_owned()];
    assert!(write_artifact_files(
        &grant,
        Root::Saved,
        &slug,
        &EditRequest {
            writes: &files(&[]),
            deletes: &missing,
            summary: None,
            title: None
        }
    )
    .is_err());
    let both = ["index.html".to_owned()];
    assert!(write_artifact_files(
        &grant,
        Root::Saved,
        &slug,
        &EditRequest {
            writes: &files(&[("index.html", "x")]),
            deletes: &both,
            summary: None,
            title: None
        }
    )
    .is_err());
}

#[test]
fn patch_requires_exactly_one_match_and_failures_mint_no_version() {
    let (worktree, grant, slug) = make("patch");
    put(
        &grant,
        &slug,
        &[("index.html", "<p>a</p><p>a</p><b>once</b>")],
    )
    .unwrap();
    let edit = |old: &str, new: &str| FilePatchEdit {
        old_text: old.into(),
        new_text: new.into(),
    };
    let patch = |edits: &[FilePatchEdit]| {
        patch_artifact_file(&grant, Root::Saved, &slug, "index.html", edits, None)
    };

    assert!(patch(&[edit("a", "b")])
        .unwrap_err()
        .message
        .contains("Edit 1: oldText matches 2 places"));
    assert!(patch(&[edit("zzz", "b")])
        .unwrap_err()
        .message
        .contains("not found"));
    assert!(patch(&[edit("", "b")])
        .unwrap_err()
        .message
        .contains("must not be empty"));
    // Edit 2 fails, so edit 1 must not be applied either.
    assert!(patch(&[edit("once", "twice"), edit("nope", "x")])
        .unwrap_err()
        .message
        .starts_with("Edit 2"));
    assert_eq!(
        live(&worktree, &slug, "index.html"),
        "<p>a</p><p>a</p><b>once</b>"
    );
    assert_eq!(
        open_artifact(&grant, Root::Saved, &slug, None, None)
            .unwrap()
            .current_version,
        1
    );

    assert_eq!(patch(&[edit("once", "twice")]).unwrap().number, 2);
    assert_eq!(
        live(&worktree, &slug, "index.html"),
        "<p>a</p><p>a</p><b>twice</b>"
    );
}

#[test]
fn total_size_and_file_count_are_bounded() {
    let (_, grant, slug) = make("limits");
    let two_mib = "x".repeat(MAX_FILE_BYTES);
    let over = put(
        &grant,
        &slug,
        &[
            ("a.html", &two_mib),
            ("b.js", &two_mib),
            ("c.css", &two_mib),
        ],
    );
    assert!(over.unwrap_err().message.contains("too large"));
    assert!(put(
        &grant,
        &slug,
        &[("a.html", &"x".repeat(MAX_FILE_BYTES + 1))]
    )
    .is_err());
    let many: Vec<(String, &str)> = (0..=MAX_FILES).map(|n| (format!("f{n}.js"), "x")).collect();
    let refs: Vec<(&str, &str)> = many.iter().map(|(k, v)| (k.as_str(), *v)).collect();
    assert!(put(&grant, &slug, &refs).is_err());
    assert_eq!(
        open_artifact(&grant, Root::Saved, &slug, None, None)
            .unwrap()
            .current_version,
        0
    );
}

#[test]
fn history_is_capped_and_pruned_versions_leave_the_disk() {
    let (worktree, grant, slug) = make("prune");
    for n in 1..=MAX_VERSIONS + 2 {
        put(&grant, &slug, &[("index.html", &format!("rev {n}"))]).unwrap();
    }
    let opened = open_artifact(&grant, Root::Saved, &slug, None, None).unwrap();
    assert_eq!(opened.versions.len(), MAX_VERSIONS);
    assert_eq!(opened.current_version as usize, MAX_VERSIONS + 2);
    let versions = worktree
        .join(".exec/artifacts")
        .join(&slug)
        .join("versions");
    assert!(!versions.join("v1").exists() && !versions.join("v2").exists());
    assert!(versions.join("v3").is_dir());
    assert!(versions.join(format!("v{}", MAX_VERSIONS + 2)).is_dir());
}

#[test]
fn concurrent_writers_never_share_a_version_number() {
    let (_, grant, slug) = make("race");
    let threads: Vec<_> = (0..8)
        .map(|n| {
            let (grant, slug) = (grant.clone(), slug.clone());
            std::thread::spawn(move || {
                put(&grant, &slug, &[(&format!("f{n}.js"), "x")])
                    .unwrap()
                    .number
            })
        })
        .collect();
    let mut numbers: Vec<u32> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    numbers.sort_unstable();
    assert_eq!(numbers, (1..=8).collect::<Vec<_>>());
    let row = &list_artifacts(&grant, Root::Saved).unwrap()[0];
    assert_eq!(row.files.len(), 8, "no writer's file may be lost");
}

#[test]
fn a_crash_after_the_log_commit_is_shown_and_repaired() {
    let (worktree, grant, slug) = make("crash");
    put(&grant, &slug, &[("index.html", "one")]).unwrap();
    put(&grant, &slug, &[("index.html", "two"), ("extra.js", "x")]).unwrap();

    // Simulate dying right after `versions.json` recorded v2: manifest and live files are still v1.
    let content = worktree.join("artifacts").join(&slug);
    let mut manifest = read_manifest(&content).unwrap();
    manifest.current_version = 1;
    manifest.files = vec!["index.html".to_owned()];
    write_manifest(&content, &manifest).unwrap();
    std::fs::write(content.join("index.html"), "one").unwrap();
    std::fs::remove_file(content.join("extra.js")).unwrap();

    // Read side: the complete recorded version is shown, not the half state.
    let shown = open_artifact(&grant, Root::Saved, &slug, None, None).unwrap();
    assert_eq!(
        (shown.current_version, shown.served_version_id.as_deref()),
        (2, Some("v2"))
    );
    assert!(shown.files.contains(&"extra.js".to_owned()));

    // Write side: the next write builds on v2, not on the stale live files.
    let v3 = put(&grant, &slug, &[("more.css", "m")]).unwrap();
    assert_eq!(v3.number, 3);
    assert_eq!(v3.files, vec!["extra.js", "index.html", "more.css"]);
    assert_eq!(live(&worktree, &slug, "index.html"), "two");
    assert_eq!(live(&worktree, &slug, "extra.js"), "x");
}

#[path = "operations_readonly_tests.rs"]
mod readonly;
