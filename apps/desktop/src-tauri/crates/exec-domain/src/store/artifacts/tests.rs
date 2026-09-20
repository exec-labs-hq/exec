use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use sha2::{Digest, Sha256};

use super::super::Store;
use super::helpers::sha256;
use super::{
    ArtifactStore, ArtifactWriteGrant, FinalizeStagingRequest, NewArtifactIngest,
    MAX_ARTIFACT_RANGE_BYTES,
};
use crate::store::ledger::{
    AppendItem, BeginUserTurn, ContentBlockMutation, ContentBlockStorage, ContentOrigin, ItemKind,
    ItemMutation, ItemSource, NewTurn,
};

fn temp_dir(tag: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
        "exec-artifacts-{tag}-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&path).unwrap();
    path
}

fn store_with_artifact_owner() -> Store {
    let store = crate::store::tests::store_with_conversation();
    store
        .begin_user_turn(BeginUserTurn {
            item: AppendItem {
                id: "user-item-1",
                conversation_id: "conversation-1",
                user_id: "user-1",
                source: ItemSource::User,
                kind: ItemKind::UserMessage,
                native_event_id: None,
                turn_id: None,
                parent_item_id: None,
                content_origin: ContentOrigin::HumanProvided,
                rights_basis: "user_authored",
                text_content: Some("Run the tool"),
                payload_json: None,
                now: 10,
            },
            turn: NewTurn {
                id: "turn-1",
                conversation_id: "conversation-1",
                user_item_id: "user-item-1",
                native_turn_id: Some("native-turn-1"),
                harness_id: "codex",
                model_id: None,
                adapter_version: None,
                now: 10,
            },
        })
        .unwrap();
    store
        .upsert_current_item(ItemMutation {
            id: "tool-item-1",
            conversation_id: "conversation-1",
            user_id: "user-1",
            canonical_key: "tool:1",
            turn_id: Some("turn-1"),
            parent_item_id: None,
            source: ItemSource::Harness,
            kind: ItemKind::Activity,
            semantic_type: "tool_call",
            revision: 1,
            normalized_status: Some("working"),
            native_status: Some("in_progress"),
            content_origin: ContentOrigin::HarnessGenerated,
            rights_basis: "harness_output",
            text_content: Some("Running tool"),
            payload_json: None,
            recovered: false,
            post_settlement: false,
            now: 11,
        })
        .unwrap();
    let block_id = crate::store::ledger::content_block_id("conversation-1", "tool:1", "stdout");
    store
        .upsert_content_block(ContentBlockMutation {
            id: &block_id,
            user_id: "user-1",
            conversation_item_id: "tool-item-1",
            block_key: "stdout",
            ordinal: 0,
            content_model_version: 1,
            semantic_type: "tool_output",
            relation: Some("vendor.stdout"),
            label: Some("Command output"),
            media_type: Some("text/plain"),
            revision: 1,
            storage: ContentBlockStorage::PendingArtifact("stdout:1"),
            metadata_json: None,
            complete: false,
            now: 11,
        })
        .unwrap();
    store
}

fn new_ingest<'a>(grant: &'a ArtifactWriteGrant) -> NewArtifactIngest<'a> {
    NewArtifactIngest {
        id: &grant.ingest_id,
        user_id: "user-1",
        conversation_id: "conversation-1",
        turn_id: "turn-1",
        owner_canonical_key: "tool:1",
        artifact_stream_key: "stdout:1",
        block_key: "stdout",
        ordinal: 0,
        content_model_version: 1,
        semantic_type: "tool_output",
        label: Some("Command output"),
        revision: 1,
        capability_token_hash: &grant.capability_token_hash,
        staging_name: &grant.staging_name,
        media_type: "text/plain",
        relation: Some("vendor.stdout"),
        maximum_bytes: grant.maximum_bytes,
        expires_at: grant.expires_at,
        now: 12,
    }
}

#[test]
fn stores_deduplicated_content_under_a_safe_digest_path() {
    let root = temp_dir("dedupe");
    let store = ArtifactStore::new(&root);
    let first = store.put(b"large tool output").unwrap();
    let second = store.put(b"large tool output").unwrap();

    assert_eq!(first, second);
    assert_eq!(
        first.storage_path.parent().unwrap().parent().unwrap(),
        root.join("objects")
    );
    assert_eq!(fs::read(&first.storage_path).unwrap(), b"large tool output");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn pasted_text_is_atomically_owned_by_its_conversation() {
    let root = temp_dir("pasted-text");
    let store = ArtifactStore::new(&root);
    let body = "first line\nsecond line";

    let artifact = store
        .store_pasted_text("conversation-1", body, 100)
        .unwrap();

    assert_eq!(
        artifact.storage_path.parent(),
        Some(root.join("conversation-1").as_path())
    );
    assert!(artifact
        .storage_path
        .file_name()
        .is_some_and(|name| name.to_string_lossy().contains("pasted-text")));
    assert_eq!(fs::read(&artifact.storage_path).unwrap(), body.as_bytes());
    assert_eq!(
        store
            .owned_local_path("conversation-1", &artifact.storage_path)
            .unwrap(),
        artifact.storage_path
    );
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_capability_grant_finalizes_only_its_exact_private_staging_file() {
    let root = temp_dir("grant");
    let store = ArtifactStore::new(&root);
    let grant = store.create_staging_grant(1024, 100).unwrap();
    fs::write(&grant.staging_path, b"exact tool output").unwrap();
    let digest = sha256(b"exact tool output");

    assert!(store
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: "wrong-token",
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 17,
            declared_sha256: &digest,
            maximum_bytes: grant.maximum_bytes,
            now: 10,
            expires_at: grant.expires_at,
        })
        .is_err());
    assert!(store
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 17,
            declared_sha256: &digest,
            maximum_bytes: grant.maximum_bytes,
            now: 101,
            expires_at: grant.expires_at,
        })
        .is_err());
    assert!(store
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 17,
            declared_sha256: &"0".repeat(64),
            maximum_bytes: grant.maximum_bytes,
            now: 10,
            expires_at: grant.expires_at,
        })
        .is_err());
    let finalized = store
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 17,
            declared_sha256: &digest,
            maximum_bytes: grant.maximum_bytes,
            now: 10,
            expires_at: grant.expires_at,
        })
        .unwrap();

    assert!(finalized.complete);
    assert_eq!(
        fs::read(finalized.artifact.storage_path).unwrap(),
        b"exact tool output"
    );
    assert!(!grant.staging_path.exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn finalization_refuses_a_corrupt_existing_content_address() {
    let root = temp_dir("corrupt-object");
    let store = ArtifactStore::new(&root);
    let existing = store.put(b"same bytes").unwrap();
    fs::write(&existing.storage_path, b"corrupt").unwrap();
    let grant = store.create_staging_grant(1024, 100).unwrap();
    fs::write(&grant.staging_path, b"same bytes").unwrap();

    assert!(store
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 10,
            declared_sha256: &sha256(b"same bytes"),
            maximum_bytes: grant.maximum_bytes,
            now: 10,
            expires_at: grant.expires_at,
        })
        .is_err());
    assert!(grant.staging_path.exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn interruption_preserves_nonempty_bytes_as_partial_and_discards_empty_staging() {
    let root = temp_dir("partial");
    let store = ArtifactStore::new(&root);
    let partial = store.create_staging_grant(1024, 100).unwrap();
    fs::write(&partial.staging_path, b"partial output").unwrap();
    let finalized = store
        .abort_staging(&partial.staging_name, partial.maximum_bytes)
        .unwrap()
        .unwrap();
    assert!(!finalized.complete);
    assert_eq!(
        fs::read(finalized.artifact.storage_path).unwrap(),
        b"partial output"
    );

    let empty = store.create_staging_grant(1024, 100).unwrap();
    assert_eq!(
        store
            .abort_staging(&empty.staging_name, empty.maximum_bytes)
            .unwrap(),
        None
    );
    assert!(!empty.staging_path.exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn range_reads_are_bounded_and_never_accept_a_path() {
    let root = temp_dir("range");
    let store = ArtifactStore::new(&root);
    let artifact = store.put(b"0123456789").unwrap();

    assert_eq!(store.read_range(&artifact.sha256, 3, 4).unwrap(), b"3456");
    assert!(store
        .read_range(&artifact.sha256, 0, MAX_ARTIFACT_RANGE_BYTES + 1)
        .is_err());
    assert!(store.read_range("../../secret", 0, 1).is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn artifact_export_streams_to_a_user_destination_without_exposing_source_paths() {
    let root = temp_dir("export-source");
    let export_root = temp_dir("export-destination");
    let store = ArtifactStore::new(&root);
    let artifact = store.put(b"saved tool output").unwrap();
    let destination = export_root.join("output.txt");

    store.export_copy(&artifact.sha256, &destination).unwrap();

    assert_eq!(fs::read(&destination).unwrap(), b"saved tool output");
    assert!(store.export_copy("../../secret", &destination).is_err());
    fs::remove_dir_all(root).unwrap();
    fs::remove_dir_all(export_root).unwrap();
}

#[test]
fn a_hundred_megabyte_stream_finalizes_without_loading_it_as_one_buffer() {
    let root = temp_dir("large");
    let store = ArtifactStore::new(&root);
    let bytes = 100 * 1024 * 1024_u64;
    let grant = store.create_staging_grant(bytes, 100).unwrap();
    let chunk = [0x5a_u8; 64 * 1024];
    let mut digest = Sha256::new();
    let mut file = OpenOptions::new()
        .write(true)
        .open(&grant.staging_path)
        .unwrap();
    for _ in 0..(bytes / chunk.len() as u64) {
        file.write_all(&chunk).unwrap();
        digest.update(chunk);
    }
    drop(file);
    let expected = format!("{:x}", digest.finalize());

    let finalized = store
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: bytes,
            declared_sha256: &expected,
            maximum_bytes: grant.maximum_bytes,
            now: 10,
            expires_at: grant.expires_at,
        })
        .unwrap();
    assert_eq!(finalized.artifact.byte_count, bytes);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn ingest_finalization_is_single_use_and_range_reads_require_a_live_owned_reference() {
    let root = temp_dir("ingest");
    let artifacts = ArtifactStore::new(&root);
    let store = store_with_artifact_owner();
    let grant = artifacts.create_staging_grant(1024, 100).unwrap();
    store.begin_artifact_ingest(new_ingest(&grant)).unwrap();
    fs::write(&grant.staging_path, b"durable output").unwrap();
    let digest = sha256(b"durable output");
    let ingest = store
        .claim_artifact_ingest("conversation-1", "stdout:1", 20)
        .unwrap()
        .unwrap();
    let finalized = artifacts
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 14,
            declared_sha256: &digest,
            maximum_bytes: grant.maximum_bytes,
            now: 20,
            expires_at: grant.expires_at,
        })
        .unwrap();
    let artifact_id = store
        .finish_artifact_ingest(&ingest, &finalized.artifact, true, 20)
        .unwrap();
    let replay = store
        .finalized_artifact_ingest("conversation-1", "stdout:1")
        .unwrap()
        .expect("a deterministic stream must resolve to its finalized artifact");
    assert_eq!(replay.artifact_id, artifact_id);
    assert_eq!(replay.byte_count, 14);
    assert!(replay.complete);

    assert!(store
        .finish_artifact_ingest(&ingest, &finalized.artifact, true, 21)
        .is_err());
    let identity = store
        .artifact_for_range_read("user-1", &artifact_id)
        .unwrap()
        .unwrap();
    assert_eq!(identity.sha256, digest);
    assert_eq!(identity.byte_count, 14);
    assert_eq!(
        artifacts.read_range(&identity.sha256, 8, 6).unwrap(),
        b"output"
    );
    assert!(store
        .artifact_for_range_read("user-2", &artifact_id)
        .unwrap()
        .is_none());
    let connection = store.connection.lock().unwrap();
    let (storage_kind, block_artifact_id, complete): (String, String, i64) = connection
        .query_row(
            "SELECT storage_kind,artifact_id,complete \
             FROM conversation_item_content_blocks WHERE block_key='stdout'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(storage_kind, "artifact");
    assert_eq!(block_artifact_id, artifact_id);
    assert_eq!(complete, 1);
    drop(connection);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn finalized_output_path_is_written_into_the_durable_preview() {
    let root = temp_dir("preview-path");
    let artifacts = ArtifactStore::new(&root);
    let store = store_with_artifact_owner();
    let artifact_block_id =
        crate::store::ledger::content_block_id("conversation-1", "tool:1", "stdout.full");
    store
        .connection
        .lock()
        .unwrap()
        .execute(
            "UPDATE conversation_item_content_blocks SET id=?1,block_key='stdout.full' \
             WHERE conversation_item_id='tool-item-1' AND block_key='stdout'",
            [artifact_block_id],
        )
        .unwrap();
    let preview_id = crate::store::ledger::content_block_id("conversation-1", "tool:1", "stdout");
    store
        .upsert_content_block(ContentBlockMutation {
            id: &preview_id,
            user_id: "user-1",
            conversation_item_id: "tool-item-1",
            block_key: "stdout",
            ordinal: 1,
            content_model_version: 1,
            semantic_type: "tool_output.preview",
            relation: Some("tool_output"),
            label: Some("Command output"),
            media_type: Some("text/plain"),
            revision: 1,
            storage: ContentBlockStorage::InlineText(
                "head\n\n[10 bytes omitted. Full output path is recorded after storage completes.]\n\ntail",
            ),
            metadata_json: None,
            complete: true,
            now: 11,
        })
        .unwrap();
    let grant = artifacts.create_staging_grant(1024, 100).unwrap();
    let mut request = new_ingest(&grant);
    request.block_key = "stdout.full";
    store.begin_artifact_ingest(request).unwrap();
    fs::write(&grant.staging_path, b"durable output").unwrap();
    let ingest = store
        .claim_artifact_ingest("conversation-1", "stdout:1", 20)
        .unwrap()
        .unwrap();
    let finalized = artifacts
        .finalize_staging(FinalizeStagingRequest {
            staging_name: &grant.staging_name,
            capability_token: &grant.capability_token,
            expected_token_hash: &grant.capability_token_hash,
            declared_bytes: 14,
            declared_sha256: &sha256(b"durable output"),
            maximum_bytes: grant.maximum_bytes,
            now: 20,
            expires_at: grant.expires_at,
        })
        .unwrap();

    store
        .finish_artifact_ingest(&ingest, &finalized.artifact, true, 20)
        .unwrap();

    let preview: String = store
        .connection
        .lock()
        .unwrap()
        .query_row(
            "SELECT inline_text FROM conversation_item_content_blocks \
             WHERE conversation_item_id='tool-item-1' AND block_key='stdout'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert!(preview.contains(&format!(
        "Full output: {}",
        finalized.artifact.storage_path.display()
    )));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn empty_abort_closes_the_ingest_without_creating_an_artifact() {
    let root = temp_dir("empty-ingest");
    let artifacts = ArtifactStore::new(&root);
    let store = store_with_artifact_owner();
    let grant = artifacts.create_staging_grant(1024, 100).unwrap();
    store.begin_artifact_ingest(new_ingest(&grant)).unwrap();

    assert_eq!(
        artifacts
            .abort_staging(&grant.staging_name, grant.maximum_bytes)
            .unwrap(),
        None
    );
    let ingest = store
        .claim_artifact_ingest("conversation-1", "stdout:1", 20)
        .unwrap()
        .unwrap();
    store
        .finish_unavailable_artifact_ingest(&ingest, 0, 20)
        .unwrap();
    assert!(store
        .artifact_ingest("conversation-1", "stdout:1")
        .unwrap()
        .is_none());
    let connection = store.connection.lock().unwrap();
    let status: String = connection
        .query_row(
            "SELECT status FROM artifact_ingests WHERE id=?1",
            [&grant.ingest_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(status, "failed");
    let (storage_kind, target, complete): (String, String, i64) = connection
        .query_row(
            "SELECT storage_kind,reference_json,complete \
             FROM conversation_item_content_blocks WHERE block_key='stdout'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(storage_kind, "reference");
    assert_eq!(target, r#"{"kind":"unavailable"}"#);
    assert_eq!(complete, 0);
    drop(connection);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn idle_recovery_waits_for_expiry_then_preserves_verified_partial_bytes() {
    let root = temp_dir("idle-recovery");
    let artifacts = ArtifactStore::new(&root);
    let store = store_with_artifact_owner();
    let grant = artifacts.create_staging_grant(1024, 100).unwrap();
    store.begin_artifact_ingest(new_ingest(&grant)).unwrap();
    fs::write(&grant.staging_path, b"partial after crash").unwrap();

    artifacts.recover_interrupted(&store, true, 99).unwrap();
    assert!(grant.staging_path.exists());
    assert!(store
        .artifact_ingest("conversation-1", "stdout:1")
        .unwrap()
        .is_some());

    let recovered = artifacts.recover_interrupted(&store, true, 101).unwrap();
    assert_eq!(recovered, vec!["conversation-1"]);
    assert!(!grant.staging_path.exists());
    assert!(store
        .artifact_ingest("conversation-1", "stdout:1")
        .unwrap()
        .is_none());
    let connection = store.connection.lock().unwrap();
    let (status, byte_count, artifact_count): (String, i64, i64) = connection
        .query_row(
            "SELECT ingest.status,ingest.observed_bytes, \
               (SELECT COUNT(*) FROM conversation_item_artifacts AS link \
                JOIN artifact_objects AS object ON object.id=link.artifact_id \
                WHERE object.byte_count=19) \
             FROM artifact_ingests AS ingest WHERE ingest.id=?1",
            [&grant.ingest_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(status, "partial");
    assert_eq!(byte_count, 19);
    assert_eq!(artifact_count, 1);
    drop(connection);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn an_ingest_rejects_the_wrong_turn_owner() {
    let root = temp_dir("budget");
    let artifacts = ArtifactStore::new(&root);
    let store = store_with_artifact_owner();
    let grant = artifacts.create_staging_grant(1024, 100).unwrap();
    let mut invalid = new_ingest(&grant);
    invalid.owner_canonical_key = "missing-owner";
    assert!(store.begin_artifact_ingest(invalid).is_err());
    fs::remove_file(grant.staging_path).unwrap();
    fs::remove_dir_all(root).unwrap();
}
