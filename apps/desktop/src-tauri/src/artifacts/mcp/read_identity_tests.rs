//! ID-addressed tool reads never cross into an artifact that reused its folder.
use std::sync::mpsc;
use std::time::Duration;

use super::*;
use crate::artifacts::operations::{create_artifact, discard_draft, write_artifact_files};
use crate::artifacts::test_support::{files, grant};

#[test]
fn a_waiting_file_read_refuses_a_replacement_at_the_same_slug() {
    let (worktree, grant) = grant("tool-read-identity");
    let old = create_artifact(&grant, Root::Drafts, "Reused page").unwrap();
    let content = content_dir(&grant, Root::Drafts, &old.slug).unwrap();
    let args = json!({ "artifact": old.artifact_id, "paths": ["index.html"] });
    let (waiting_tx, waiting_rx) = mpsc::sync_channel(1);
    let (resume_tx, resume_rx) = mpsc::sync_channel(1);
    let worker_grant = grant.clone();
    let pending = std::thread::spawn(move || {
        crate::artifacts::lock::before_next_lock(content, move || {
            waiting_tx.send(()).unwrap();
            resume_rx.recv_timeout(Duration::from_secs(10)).unwrap();
        });
        read(&worker_grant, args.as_object().unwrap())
    });
    waiting_rx.recv_timeout(Duration::from_secs(10)).unwrap();
    discard_draft(&grant, &old.slug).unwrap();
    let replacement = create_artifact(&grant, Root::Drafts, "Reused page").unwrap();
    assert_eq!(old.slug, replacement.slug);
    write_artifact_files(
        &grant,
        Root::Drafts,
        &replacement.slug,
        &EditRequest {
            writes: &files(&[("index.html", "replacement secret")]),
            deletes: &[],
            summary: None,
            title: None,
        },
    )
    .unwrap();
    resume_tx.send(()).unwrap();
    assert_eq!(pending.join().unwrap().unwrap_err().code, "not_found");
    let current_args = json!({ "artifact": replacement.artifact_id, "paths": ["index.html"] });
    let current = read(&grant, current_args.as_object().unwrap()).unwrap();
    assert_eq!(current["files"][0]["content"], "replacement secret");
    std::fs::remove_dir_all(worktree).unwrap();
}
