use super::*;
#[tokio::test]
async fn delete_archive_removes_unshared_legacy_blob_and_keeps_shared_blob() {
    let f = Fixture::new(false);
    let exclusive = "a".repeat(64);
    let shared = "b".repeat(64);
    let objects = f.private.conversations.join("objects");
    for hash in [&exclusive, &shared] {
        let path = objects.join(&hash[..2]).join(hash);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, "legacy artifact").unwrap();
    }
    {
        let c = f.store.lock_connection().unwrap();
        c.execute_batch("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('other','repository-1','user-1','Other',1,1,1,'other','/tmp/other'); INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('other-chat','other','user-1','Other','codex','generated','ready',1,1);").unwrap();
        for (id, chat, hash) in [
            ("a", "conversation-1", &exclusive),
            ("b", "conversation-1", &shared),
            ("c", "other-chat", &shared),
        ] {
            c.execute("INSERT INTO artifact_objects(id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at) VALUES(?1,'user-1',?2,?3,1,'text/plain','tool_output',?4,1)", rusqlite::params![id,chat,hash,objects.join(&hash[..2]).join(hash).to_string_lossy()]).unwrap();
        }
    }
    assert_eq!(
        f.delete("user-1").await.unwrap().state,
        OperationState::Succeeded
    );
    assert!(!objects.join(&exclusive[..2]).join(&exclusive).exists());
    assert!(objects.join(&shared[..2]).join(&shared).exists());
}

#[test]
fn deletion_rechecks_legacy_blob_after_both_archives_captured_shared_ownership() {
    let f = Fixture::new(false);
    let hash = "c".repeat(64);
    let blob = f
        .private
        .conversations
        .join("objects")
        .join(&hash[..2])
        .join(&hash);
    std::fs::create_dir_all(blob.parent().unwrap()).unwrap();
    std::fs::write(&blob, "legacy shared").unwrap();
    f.store.lock_connection().unwrap().execute_batch("INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path,state) VALUES('other','repository-1','user-1','Other',1,1,1,'other','','archived'); INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('other-chat','other','user-1','Other','codex','generated','ready',1,1);").unwrap();
    for (id, chat) in [("a", "conversation-1"), ("b", "other-chat")] {
        f.store.lock_connection().unwrap().execute("INSERT INTO artifact_objects(id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at) VALUES(?1,'user-1',?2,?3,1,'text/plain','tool_output',?4,1)", rusqlite::params![id,chat,hash,blob.to_string_lossy()]).unwrap();
    }
    let repo = f
        .store
        .repository("user-1", "repository-1")
        .unwrap()
        .unwrap();
    let captured: Vec<_> = ["thread-1", "other"]
        .into_iter()
        .map(|id| {
            let t = f.store.archived_thread("user-1", id).unwrap().unwrap();
            let d = f.store.archived_deletion_data("user-1", id).unwrap();
            let paths = super::super::delete_archive_files::owned_paths(
                &f.private,
                &f.visible,
                &repo,
                &t,
                &d.conversation_ids,
                &d.staging_names,
            )
            .unwrap();
            (id, paths)
        })
        .collect();
    for (id, paths) in captured {
        super::super::delete_archive::finalize_deletion(&f.store, "user-1", id, &paths, &f.private)
            .unwrap();
    }
    assert!(
        !blob.exists(),
        "the last owner must remove the shared legacy blob"
    );
}
