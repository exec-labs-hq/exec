//! Exact IDs supplied by callers survive artifact folder reuse.
use crate::artifacts::files::{content_dir, Root};
use crate::artifacts::manifest::read_manifest;
use crate::artifacts::operations::{
    create_artifact, discard_draft, open_artifact, write_artifact_files,
};
use crate::artifacts::operations_write::EditRequest;
use crate::artifacts::test_support::{files, grant};

#[test]
fn an_explicit_old_identity_cannot_authorize_a_replacement() {
    use crate::artifacts::operations_lifecycle::discard_draft_for_id;
    use crate::artifacts::operations_write::{
        patch_artifact_file_for_id, write_artifact_files_for_id, FilePatchEdit,
    };
    let (worktree, grant) = grant("explicit-identity");
    let old = create_artifact(&grant, Root::Drafts, "Same title").unwrap();
    discard_draft(&grant, &old.slug).unwrap();
    let new = create_artifact(&grant, Root::Drafts, "Same title").unwrap();
    assert_eq!(old.slug, new.slug);
    write_artifact_files(
        &grant,
        Root::Drafts,
        &new.slug,
        &EditRequest {
            writes: &files(&[("index.html", "replacement")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    let writes = files(&[("index.html", "wrong")]);
    let request = EditRequest {
        writes: &writes,
        deletes: &[],
        summary: None,
        title: None,
    };
    assert_eq!(
        write_artifact_files_for_id(&grant, Root::Drafts, &old.slug, &old.artifact_id, &request)
            .unwrap_err()
            .code,
        "not_found"
    );
    let edits = [FilePatchEdit {
        old_text: "replacement".into(),
        new_text: "wrong".into(),
    }];
    assert_eq!(
        patch_artifact_file_for_id(
            &grant,
            Root::Drafts,
            &old.slug,
            &old.artifact_id,
            "index.html",
            &edits,
            None
        )
        .unwrap_err()
        .code,
        "not_found"
    );
    assert!(discard_draft_for_id(&grant, &old.slug, &old.artifact_id).is_err());
    let content = content_dir(&grant, Root::Drafts, &new.slug).unwrap();
    assert_eq!(read_manifest(&content).unwrap().current_version, 1);
    assert_eq!(
        std::fs::read_to_string(content.join("index.html")).unwrap(),
        "replacement"
    );
    std::fs::remove_dir_all(worktree).unwrap();
}

#[test]
fn inspection_admission_rechecks_identity_after_waiting_for_a_reused_folder() {
    use std::sync::mpsc;
    use std::time::Duration;

    let (worktree, grant) = grant("inspect-identity");
    let old = create_artifact(&grant, Root::Drafts, "Reused page").unwrap();
    let content = content_dir(&grant, Root::Drafts, &old.slug).unwrap();
    let (waiting_tx, waiting_rx) = mpsc::sync_channel(1);
    let (resume_tx, resume_rx) = mpsc::sync_channel(1);
    let (worker_grant, worker_slug, expected_id) =
        (grant.clone(), old.slug.clone(), old.artifact_id.clone());
    let admission = std::thread::spawn(move || {
        crate::artifacts::lock::before_next_lock(content, move || {
            waiting_tx.send(()).unwrap();
            resume_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        });
        open_artifact(
            &worker_grant,
            Root::Drafts,
            &worker_slug,
            Some(&expected_id),
            None,
        )
    });
    waiting_rx.recv_timeout(Duration::from_secs(10)).unwrap();
    discard_draft(&grant, &old.slug).unwrap();
    let replacement = create_artifact(&grant, Root::Drafts, "Reused page").unwrap();
    assert_eq!(old.slug, replacement.slug);
    assert_ne!(old.artifact_id, replacement.artifact_id);
    write_artifact_files(
        &grant,
        Root::Drafts,
        &replacement.slug,
        &EditRequest {
            writes: &files(&[("index.html", "replacement")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    resume_tx.send(()).unwrap();
    assert_eq!(admission.join().unwrap().unwrap_err().code, "not_found");
    let current = open_artifact(
        &grant,
        Root::Drafts,
        &replacement.slug,
        Some(&replacement.artifact_id),
        None,
    )
    .unwrap();
    assert_eq!(current.entry.as_deref(), Some("index.html"));
    std::fs::remove_dir_all(worktree).unwrap();
}
