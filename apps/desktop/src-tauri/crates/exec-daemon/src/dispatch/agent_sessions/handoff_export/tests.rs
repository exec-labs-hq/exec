use super::*;
use exec_domain::store::ledger::{
    AppendItem, ContentBlockMutation, ContentBlockStorage, ContentOrigin, ItemKind, ItemSource,
    NewTurn,
};

fn fixture() -> Store {
    let store = Store::open_in_memory().unwrap();
    store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('u','u@test',1,1);
         INSERT INTO repositories(id,user_id,name,origin,path,base_branch,created_at,updated_at) VALUES('r','u','R','local','/tmp','main',1,1);
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('t','r','u','T',1,1,1,'b','/tmp');
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('c','t','u','C','codex','generated','idle',1,1);"
    ).unwrap();
    for (id, kind, text, payload) in [
        ("user", ItemKind::UserMessage, "Fix the failure", None),
        (
            "assistant",
            ItemKind::AssistantMessage,
            "Checking the failure",
            None,
        ),
        (
            "tool",
            ItemKind::Activity,
            "Command output",
            Some("{\"status\":\"failed\",\"toolCallId\":\"call-1\"}"),
        ),
    ] {
        store
            .append_item(AppendItem {
                id,
                conversation_id: "c",
                user_id: "u",
                source: ItemSource::Harness,
                kind,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HarnessGenerated,
                rights_basis: "harness_output",
                text_content: Some(text),
                payload_json: payload,
                now: 1,
            })
            .unwrap();
    }
    store
        .begin_turn(NewTurn {
            id: "turn",
            conversation_id: "c",
            user_item_id: "user",
            native_turn_id: None,
            harness_id: "codex",
            model_id: None,
            adapter_version: None,
            now: 1,
        })
        .unwrap();
    store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversation_items SET turn_id='turn' WHERE id='tool'",
            [],
        )
        .unwrap();
    store
}

fn block(store: &Store, ordinal: i64, storage: ContentBlockStorage<'_>) {
    let id = format!("block-{ordinal}");
    store
        .upsert_content_block(ContentBlockMutation {
            id: &id,
            user_id: "u",
            conversation_item_id: "tool",
            block_key: &id,
            ordinal,
            content_model_version: 1,
            semantic_type: "tool.output",
            relation: None,
            label: None,
            media_type: Some("text/plain"),
            revision: 0,
            storage,
            metadata_json: Some("{\"exitCode\":7}"),
            complete: true,
            now: 1,
        })
        .unwrap();
}

#[test]
fn exports_every_block_and_tool_status_in_order() {
    let store = fixture();
    for ordinal in 0..66 {
        block(
            &store,
            ordinal,
            ContentBlockStorage::InlineText(&format!("output-{ordinal}")),
        );
    }
    let artifacts = ArtifactStore::new(PathBuf::from("/nonexistent"));
    let out = tempfile::tempdir().unwrap();
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: out.path(),
    };
    let path = export_conversation(&src, "u", "c", "C").unwrap();
    let text = std::fs::read_to_string(path).unwrap();
    assert!(text.contains("output-65"), "block 65 was silently omitted");
    assert!(text.contains("exitCode"), "tool metadata was omitted");
    assert!(text.contains("call-1"), "tool payload was omitted");
    assert!(text.find("Fix the failure").unwrap() < text.find("Checking the failure").unwrap());
}

fn artifact_fixture(store: &Store, root: &Path, bytes: &[u8]) -> PathBuf {
    let path = root.join("c/output.txt");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    store.lock_connection().unwrap().execute(
        "INSERT INTO artifact_objects(id,user_id,conversation_id,sha256,byte_count,media_type,classification,storage_path,created_at) VALUES('a','u','c','hash',?1,'text/plain','tool_output',?2,1)",
        (bytes.len() as i64, path.display().to_string()),
    ).unwrap();
    block(store, 0, ContentBlockStorage::Artifact("a"));
    path
}

#[test]
fn exports_large_tool_output_without_cutting_off_the_end() {
    let store = fixture();
    let root = tempfile::tempdir().unwrap();
    let artifacts = ArtifactStore::new(root.path().join("artifacts"));
    let mut bytes = vec![b'x'; 16 * 1024 * 1024];
    bytes.extend_from_slice(b"TAIL_OF_LARGE_OUTPUT");
    artifact_fixture(&store, &root.path().join("artifacts"), &bytes);
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: &root.path().join("handoffs"),
    };
    let path = export_conversation(&src, "u", "c", "C").unwrap();
    assert!(std::fs::read_to_string(path)
        .unwrap()
        .contains("TAIL_OF_LARGE_OUTPUT"));
}

#[test]
fn missing_tool_output_fails_the_export_instead_of_claiming_full_context() {
    let store = fixture();
    let root = tempfile::tempdir().unwrap();
    let artifacts = ArtifactStore::new(root.path().join("artifacts"));
    let path = artifact_fixture(&store, &root.path().join("artifacts"), b"output");
    std::fs::remove_file(path).unwrap();
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: &root.path().join("handoffs"),
    };
    assert!(export_conversation(&src, "u", "c", "C").is_err());
}

#[test]
fn exports_tool_metadata_even_when_the_tool_has_content() {
    let store = fixture();
    block(&store, 0, ContentBlockStorage::InlineText("tool output"));
    let root = tempfile::tempdir().unwrap();
    let artifacts = ArtifactStore::new(root.path().join("artifacts"));
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: &root.path().join("handoffs"),
    };
    let text = std::fs::read_to_string(export_conversation(&src, "u", "c", "C").unwrap()).unwrap();
    assert!(text.contains("call-1") && text.contains("exitCode"));
}

#[test]
fn subsequent_forks_do_not_overwrite_an_earlier_forks_history() {
    let store = fixture();
    let root = tempfile::tempdir().unwrap();
    let artifacts = ArtifactStore::new(root.path().join("artifacts"));
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: &root.path().join("handoffs"),
    };
    let first = export_conversation(&src, "u", "c", "C").unwrap();
    let second = export_conversation(&src, "u", "c", "C").unwrap();
    assert_ne!(first, second, "both forks refer to a mutable shared file");
}

#[test]
fn includes_user_attached_prompt_text_that_has_no_content_block() {
    let store = fixture();
    let root = tempfile::tempdir().unwrap();
    let artifacts = ArtifactStore::new(root.path().join("artifacts"));
    artifact_fixture(
        &store,
        &root.path().join("artifacts"),
        b"ATTACHED_CONTEXT_SENTINEL",
    );
    store.lock_connection().unwrap().execute_batch(
        "DELETE FROM conversation_item_content_blocks WHERE conversation_item_id='tool';
         DELETE FROM conversation_item_artifacts WHERE conversation_item_id='tool';
         INSERT INTO conversation_item_artifacts(id,conversation_item_id,artifact_id,relation,created_at) VALUES('user-link','user','a','attachment',1);"
    ).unwrap();
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: &root.path().join("handoffs"),
    };
    let text = std::fs::read_to_string(export_conversation(&src, "u", "c", "C").unwrap()).unwrap();
    assert!(text.contains("ATTACHED_CONTEXT_SENTINEL"));
}

#[test]
fn rejects_unsafe_conversation_ids() {
    let store = Store::open_in_memory().unwrap();
    let artifacts = ArtifactStore::new(std::path::PathBuf::from("/nonexistent"));
    let out = tempfile::tempdir().unwrap();
    let src = Sources {
        store: &store,
        artifacts: &artifacts,
        output_dir: out.path(),
    };
    assert!(export_conversation(&src, "u", "../escape", "t").is_err());
    assert!(export_conversation(&src, "u", "unknown-conversation", "t").is_err());
}

#[test]
fn binary_attachments_do_not_corrupt_the_readable_transcript() {
    for block_media in ["attachment", "missing", "text/plain"] {
        let store = fixture();
        let root = tempfile::tempdir().unwrap();
        let artifacts = ArtifactStore::new(root.path().join("artifacts"));
        let bytes = b"\x89PNG\r\n\x1a\n\xff";
        let original = artifact_fixture(&store, &root.path().join("artifacts"), bytes);
        store.lock_connection().unwrap().execute_batch(
        "DELETE FROM conversation_item_content_blocks WHERE conversation_item_id='tool';
         DELETE FROM conversation_item_artifacts WHERE conversation_item_id='tool';
         UPDATE artifact_objects SET media_type='image/png' WHERE id='a';
         INSERT INTO conversation_item_artifacts(id,conversation_item_id,artifact_id,relation,created_at) VALUES('image-link','user','a','attachment',1);"
    ).unwrap();
        if block_media != "attachment" {
            block(&store, 0, ContentBlockStorage::Artifact("a"));
            store.lock_connection().unwrap().execute(
            "UPDATE conversation_item_content_blocks SET media_type=?1 WHERE conversation_item_id='tool'",
            [if block_media == "missing" { None } else { Some(block_media) }],
        ).unwrap();
        }
        let src = Sources {
            store: &store,
            artifacts: &artifacts,
            output_dir: &root.path().join("handoffs"),
        };
        let transcript = export_conversation(&src, "u", "c", "C").unwrap();
        let text =
            std::fs::read_to_string(transcript).expect("binary data corrupted the transcript");
        let path = text
            .lines()
            .find_map(|line| line.strip_prefix("Attachment file: "))
            .expect("binary attachment was lost");
        std::fs::remove_file(original).unwrap();
        assert_eq!(std::fs::read(path).unwrap(), bytes);
    }
}
