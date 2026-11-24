//! Save, archive, legacy scope and document grant limits for personal resources.
use super::personal_manifest_tests::{artifact, ART};
use super::personal_open_tests::{declared, list, open, save, target};
use super::personal_receipt_tests::fixture;
use super::*;

#[test]
fn save_is_versioned_atomic_and_refuses_a_stale_expectation() {
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap();
    let opened = open(&f, &thread, id, Some(&claim)).unwrap();
    let at = opened["admission"]["modifiedAt"].as_u64().unwrap();
    assert_eq!(
        save(&f, &thread, id, &claim, at + 1).unwrap_err(),
        "conflict"
    );
    assert_eq!(
        std::fs::read_to_string(f.folder.join("report.md")).unwrap(),
        "Done"
    );
    let saved = save(&f, &thread, id, &claim, at).unwrap();
    assert_eq!(saved["resourceId"], id);
    assert_eq!(
        std::fs::read_to_string(f.folder.join("report.md")).unwrap(),
        "edited"
    );
    // Manifest resources are not edited through the file save.
    artifact(&f, "artifacts", "plan", ART, 1);
    let attributed = PersonalClaim { ..claim.clone() };
    assert!(f
        .tasks
        .save_personal_resource(
            &f.tree.store,
            &target(&thread, ART, Some(&attributed)),
            "x",
            PersonalSaveExpectation {
                modified_at: 0,
                sha256: "0"
            },
            &|| Ok(())
        )
        .is_err());
}

#[test]
fn an_archived_chat_stays_readable_but_refuses_every_mutation() {
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap();
    let at = open(&f, &thread, id, Some(&claim)).unwrap()["admission"]["modifiedAt"]
        .as_u64()
        .unwrap();
    f.tree
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=5 WHERE id=(SELECT parent_conversation_id FROM runs WHERE id=?1)",
            [&f.tree.run_id],
        )
        .unwrap();
    let listed = list(&f, "user-1", &thread).unwrap();
    assert_eq!(listed["access"], "read_only");
    let opened = open(&f, &thread, id, Some(&claim)).unwrap();
    assert_eq!(opened["access"], "read_only");
    assert_eq!(opened["admission"]["readOnly"], true);
    assert_eq!(opened["admission"]["content"], "Done");
    assert_eq!(save(&f, &thread, id, &claim, at).unwrap_err(), "read_only");
    assert_eq!(
        std::fs::read_to_string(f.folder.join("report.md")).unwrap(),
        "Done"
    );
}

#[test]
fn a_legacy_shared_task_scope_is_never_a_personal_scope() {
    let f = fixture();
    let legacy = f.tasks.root.join("11111111-1111-4111-8111-111111111111");
    std::fs::create_dir_all(&legacy).unwrap();
    let candidate = crate::store::Thread {
        loop_info: None,
        id: "11111111-1111-4111-8111-111111111111".into(),
        repository_id: None,
        kind: crate::store::ThreadKind::Task,
        title: "Tasks".into(),
        branch: String::new(),
        worktree_path: legacy.to_string_lossy().into_owned(),
        last_active: 1,
        pinned: false,
        created_at: 1,
        updated_at: 1,
        state: "active".into(),
        archive_commit: None,
        archived_at: None,
    };
    f.tree
        .store
        .insert_plain_task_thread("user-1", &candidate)
        .unwrap();
    assert_eq!(list(&f, "user-1", &candidate.id).unwrap_err(), "not_found");
}

#[test]
fn a_document_grant_is_one_exact_claimed_file_and_nothing_else() {
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap();
    let path = |user: &'static str, id: &str, claim: Option<&PersonalClaim>| {
        f.tasks
            .personal_document_grant(
                &f.tree.store,
                &PersonalTarget {
                    user,
                    ..target(&thread, id, claim)
                },
            )
            .map(|grant| grant.path)
    };
    assert_eq!(
        path("user-1", id, Some(&claim)).unwrap(),
        f.folder.join("report.md")
    );
    assert_eq!(
        path("user-1", id, None).unwrap(),
        f.folder.join("report.md"),
        "an ordinary Task file needs no claim"
    );
    assert!(path("user-2", id, Some(&claim)).is_err());
    artifact(&f, "artifacts", "plan", ART, 1);
    assert!(
        path("user-1", ART, None).is_err(),
        "a manifest resource is not a document"
    );
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("s.md"), "s").unwrap();
        std::fs::remove_file(f.folder.join("report.md")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("s.md"), f.folder.join("report.md"))
            .unwrap();
        assert!(path("user-1", id, Some(&claim)).is_err());
    }
}

#[cfg(unix)]
#[test]
fn a_document_grant_carries_the_checked_files_inode_size_and_time() {
    use std::os::unix::fs::MetadataExt;
    let f = fixture();
    let (thread, item, claim) = declared(&f);
    let id = item["resourceId"].as_str().unwrap();
    let grant = f
        .tasks
        .personal_document_grant(&f.tree.store, &target(&thread, id, Some(&claim)))
        .unwrap();
    let metadata = std::fs::metadata(f.folder.join("report.md")).unwrap();
    assert_eq!(
        (grant.device, grant.inode, grant.size),
        (metadata.dev(), metadata.ino(), 4)
    );
    let nanos = metadata.mtime() as u128 * 1_000_000_000 + metadata.mtime_nsec() as u128;
    assert_eq!(grant.modified_ns, nanos);
}
