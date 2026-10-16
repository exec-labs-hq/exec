use super::*;
use crate::artifacts::duplicate::duplicate_artifact;
use crate::artifacts::files::{durability::take_synchronized, ArtifactGrant, Root};
use crate::artifacts::operations::{
    create_artifact, open_artifact, read_files, restore_version, write_artifact_files,
};
use crate::artifacts::test_support::{files, grant};

fn put(
    grant: &ArtifactGrant,
    folder: &str,
    writes: &[(&str, &str)],
    deletes: &[&str],
) -> Result<ArtifactVersionRecord, ServiceError> {
    write_artifact_files(
        grant,
        Root::Saved,
        folder,
        &EditRequest {
            writes: &files(writes),
            deletes: &deletes
                .iter()
                .map(|name| (*name).to_owned())
                .collect::<Vec<_>>(),
            summary: None,
            title: None,
        },
    )
}

#[test]
fn persisted_version_ids_cannot_prune_outside_the_artifact() {
    for traversal in [false, true] {
        let (worktree, grant) = grant("prune-escape");
        let source = create_artifact(&grant, Root::Saved, "Prune").unwrap();
        put(&grant, &source.slug, &[("index.html", "one")], &[]).unwrap();
        let victim = worktree.join("victim");
        std::fs::create_dir(&victim).unwrap();
        std::fs::write(victim.join("keep.txt"), "keep").unwrap();
        let content = worktree.join("artifacts").join(&source.slug);
        let wiring = worktree.join(".exec/artifacts").join(&source.slug);
        let mut manifest = read_manifest(&content).unwrap();
        manifest.current_version = MAX_VERSIONS as u32;
        write_manifest(&content, &manifest).unwrap();
        let original = read_versions(&wiring).unwrap().versions.remove(0);
        let mut log = ArtifactVersionsLog {
            versions: (1..=MAX_VERSIONS)
                .map(|number| {
                    let mut record = original.clone();
                    record.number = number as u32;
                    record.id = format!("v{number}");
                    record
                })
                .collect(),
        };
        log.versions[0].id = if traversal {
            "../../../../victim".to_owned()
        } else {
            victim.to_string_lossy().into_owned()
        };
        write_versions(&wiring, &log).unwrap();
        let result = put(&grant, &source.slug, &[("index.html", "two")], &[]);
        assert!(
            victim.join("keep.txt").is_file(),
            "untrusted history deleted an unrelated directory"
        );
        assert!(
            result.is_err(),
            "invalid persisted version IDs must fail before committing"
        );
        std::fs::remove_dir_all(worktree).unwrap();
    }
}

#[test]
fn file_directory_transitions_and_restore_remain_writable() {
    let (worktree, grant) = grant("shape-transition");
    let source = create_artifact(&grant, Root::Saved, "Shapes").unwrap();
    put(
        &grant,
        &source.slug,
        &[("index.html", "one"), ("assets", "flat")],
        &[],
    )
    .unwrap();
    put(
        &grant,
        &source.slug,
        &[("assets/nested/app.js", "nested")],
        &["assets"],
    )
    .unwrap();
    put(
        &grant,
        &source.slug,
        &[("assets", "flat again")],
        &["assets/nested/app.js"],
    )
    .unwrap();
    restore_version(&grant, Root::Saved, &source.slug, "v2").unwrap();
    let content = worktree.join("artifacts").join(&source.slug);
    assert_eq!(
        std::fs::read_to_string(content.join("assets/nested/app.js")).unwrap(),
        "nested"
    );
    restore_version(&grant, Root::Saved, &source.slug, "v1").unwrap();
    assert_eq!(
        std::fs::read_to_string(content.join("assets")).unwrap(),
        "flat"
    );
    put(
        &grant,
        &source.slug,
        &[("index.html", "still writable")],
        &[],
    )
    .unwrap();
    std::fs::remove_dir_all(worktree).unwrap();
}

#[test]
fn committed_shape_transitions_recover_from_stale_manifest() {
    for (nested_before, partial) in [(false, false), (true, false), (false, true), (true, true)] {
        let (worktree, grant) = grant("shape-recovery");
        let source = create_artifact(&grant, Root::Saved, "Recover").unwrap();
        let before = if nested_before {
            "assets/nested/app.js"
        } else {
            "assets"
        };
        let after = if nested_before {
            "assets"
        } else {
            "assets/nested/app.js"
        };
        put(
            &grant,
            &source.slug,
            &[("index.html", "one"), (before, "old")],
            &[],
        )
        .unwrap();
        let wiring = worktree.join(".exec/artifacts").join(&source.slug);
        let mut log = read_versions(&wiring).unwrap();
        let mut pending = log.versions[0].clone();
        pending.id = "v2".to_owned();
        pending.number = 2;
        pending.files = vec![after.to_owned(), "index.html".to_owned()];
        let snapshot = directory(&wiring.join("versions/v2"), true).unwrap();
        write_checked_file(&snapshot, Path::new(after), b"new").unwrap();
        write_checked_file(&snapshot, Path::new("index.html"), b"two").unwrap();
        log.versions.push(pending);
        write_versions(&wiring, &log).unwrap();
        if partial {
            let content = worktree.join("artifacts").join(&source.slug);
            if nested_before {
                std::fs::remove_dir_all(content.join("assets")).unwrap();
            } else {
                std::fs::remove_file(content.join(before)).unwrap();
            }
            if let Some(parent) = content.join(after).parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(content.join(after), "partially applied").unwrap();
        }
        let record = put(&grant, &source.slug, &[("index.html", "three")], &[]).unwrap();
        assert_eq!(record.number, 3);
        assert_eq!(
            std::fs::read_to_string(worktree.join("artifacts").join(&source.slug).join(after))
                .unwrap(),
            "new"
        );
        std::fs::remove_dir_all(worktree).unwrap();
    }
}

#[test]
fn reserved_manifest_subtrees_fail_before_a_version_is_committed() {
    let (worktree, grant) = grant("reserved-shape");
    let source = create_artifact(&grant, Root::Saved, "Reserved").unwrap();
    for path in [
        "artifact.json/app.js",
        "artifact.json/",
        "ARTIFACT.JSON/app.js",
    ] {
        assert!(put(&grant, &source.slug, &[(path, "bad")], &[]).is_err());
        let snapshot = open_artifact(&grant, Root::Saved, &source.slug, None, None).unwrap();
        assert_eq!(
            snapshot.current_version, 0,
            "invalid manifest path committed a broken version"
        );
    }
    std::fs::remove_dir_all(worktree).unwrap();
}

#[test]
fn duplication_uses_the_committed_version_when_live_files_are_stale() {
    for (new_file, stale_manifest) in [(false, true), (true, true), (false, false)] {
        let (worktree, grant) = grant("duplicate-recovery");
        let source = create_artifact(&grant, Root::Saved, "Recover copy").unwrap();
        put(&grant, &source.slug, &[("index.html", "one")], &[]).unwrap();
        let content = worktree.join("artifacts").join(&source.slug);
        let old = read_manifest(&content).unwrap();
        let mut next = vec![("index.html", "two")];
        if new_file {
            next.push(("extra.js", "extra"));
        }
        put(&grant, &source.slug, &next, &[]).unwrap();
        if stale_manifest {
            write_manifest(&content, &old).unwrap();
        }
        std::fs::write(content.join("index.html"), "one").unwrap();
        if new_file {
            std::fs::remove_file(content.join("extra.js")).unwrap();
        }
        let copy = duplicate_artifact(&grant, Root::Saved, &source.slug).unwrap();
        let copied = read_files(
            &grant,
            Root::Drafts,
            &copy.slug,
            None,
            &["index.html".to_owned()],
            1024,
        )
        .unwrap();
        assert_eq!(
            copied[0].content, "two",
            "duplicate copied stale live content"
        );
        if new_file {
            assert_eq!(
                read_files(
                    &grant,
                    Root::Drafts,
                    &copy.slug,
                    None,
                    &["extra.js".to_owned()],
                    1024
                )
                .unwrap()[0]
                    .content,
                "extra"
            );
        }
        crate::artifacts::operations::discard_draft(&grant, &copy.slug).unwrap();
        std::fs::remove_dir_all(worktree).unwrap();
    }
}

#[test]
fn file_snapshot_and_folder_publications_sync_their_directory_entries() {
    let (worktree, grant) = grant("directory-durability");
    let source = create_artifact(&grant, Root::Saved, "Durable").unwrap();
    take_synchronized();
    put(
        &grant,
        &source.slug,
        &[("index.html", "durable"), ("assets/app.js", "durable")],
        &[],
    )
    .unwrap();
    let synced = take_synchronized();
    let wiring = worktree.join(".exec/artifacts").join(&source.slug);
    let snapshot = synced
        .iter()
        .rposition(|path| path == &wiring.join("versions"));
    let log = synced.iter().position(|path| path == &wiring);
    assert!(
        snapshot.is_some(),
        "snapshot rename did not sync its directory"
    );
    assert!(
        log.is_some(),
        "versions log rename did not sync its directory"
    );
    let staged_file = synced
        .iter()
        .rposition(|path| path.starts_with(wiring.join("versions/.v1.tmp")))
        .unwrap();
    assert!(
        staged_file < snapshot.unwrap(),
        "snapshot rename must sync after all staged file writes"
    );
    assert!(
        snapshot.unwrap() < log.unwrap(),
        "snapshot must be durable before the log commits"
    );
    assert!(synced.contains(&worktree.join("artifacts").join(&source.slug).join("assets")));
    let from = directory(&worktree.join("from/item"), true).unwrap();
    let to_parent = directory(&worktree.join("to"), true).unwrap();
    take_synchronized();
    crate::artifacts::transfer::move_tree(&from, &to_parent.join("item")).unwrap();
    let synced = take_synchronized();
    assert!(synced.contains(&worktree.join("from")) && synced.contains(&to_parent));
    std::fs::remove_dir_all(worktree).unwrap();
}
