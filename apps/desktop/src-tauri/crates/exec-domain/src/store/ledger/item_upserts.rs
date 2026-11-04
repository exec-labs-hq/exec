use super::*;

impl Store {
    pub fn append_item_upsert_event(
        &self,
        conversation_id: &str,
        envelope: &HarnessEventEnvelope,
        event: &ItemUpsertEvent,
        now: i64,
    ) -> Result<(), LedgerError> {
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user_id: String = transaction
            .query_row(
                "SELECT user_id FROM conversations WHERE id=?1 AND deleted_at IS NULL",
                [conversation_id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(LedgerError::UnknownConversation)?;
        let turn_id = exact_turn_id_in_transaction(
            &transaction,
            conversation_id,
            envelope.exec_turn_id.as_deref(),
        )?
        .ok_or_else(|| LedgerError::InvalidEvent("item upsert requires an exact turn".into()))?;
        let parent_item_id = event
            .parent_canonical_key
            .as_deref()
            .map(|canonical_key| {
                transaction
                    .query_row(
                        "SELECT conversation_item_id FROM conversation_item_identities \
                         WHERE conversation_id=?1 AND canonical_key=?2",
                        params![conversation_id, canonical_key],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(LedgerError::from)
                    .and_then(|value| {
                        value.ok_or_else(|| {
                            LedgerError::InvalidEvent("item parent has not been committed".into())
                        })
                    })
            })
            .transpose()?;
        let text_content = if event.semantic_type == "assistant.message" {
            let text = event
                .blocks
                .iter()
                .filter_map(|block| match &block.storage {
                    HarnessContentBlockStorageV1::InlineText { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<String>();
            (!text.is_empty()).then_some(text)
        } else {
            None
        };
        // A blank label would hide the tool's name for good, so only text a
        // reader can see is stored; readers fall back on the semantic type.
        let label = event
            .title
            .as_deref()
            .map(str::trim)
            .filter(|title| !title.is_empty());
        let payload_json = serde_json::to_string(&serde_json::json!({
            "kind": "item_upsert",
            "itemId": event.native_item_id,
            "label": label,
            "status": event.normalized_status.to_string(),
            "semanticType": event.semantic_type,
        }))
        .map_err(|error| LedgerError::InvalidEvent(error.to_string()))?;
        let item_id = format!(
            "canonical:{}",
            content_hash(&format!("{conversation_id}:{}", event.canonical_key))
        );
        let normalized_status = event.normalized_status.to_string();
        let mutation = ItemMutation {
            id: &item_id,
            conversation_id,
            user_id: &user_id,
            canonical_key: &event.canonical_key,
            turn_id: Some(&turn_id),
            parent_item_id: parent_item_id.as_deref(),
            source: ItemSource::Harness,
            kind: if event.semantic_type == "assistant.message" {
                ItemKind::AssistantMessage
            } else {
                ItemKind::Activity
            },
            semantic_type: &event.semantic_type,
            revision: event.revision,
            normalized_status: Some(&normalized_status),
            native_status: event.native_status.as_deref(),
            content_origin: ContentOrigin::HarnessGenerated,
            rights_basis: "harness_output",
            text_content: text_content.as_deref(),
            payload_json: Some(&payload_json),
            recovered: event.recovered.unwrap_or(false),
            post_settlement: turn_is_terminal(&transaction, &turn_id)?,
            now,
        };
        validate_item_mutation(&mutation)?;
        let payload_sha256 = canonical_item_upsert_payload_hash(event)?;
        let item_result =
            upsert_current_item_in_transaction(&transaction, &mutation, &payload_sha256)?;
        if matches!(
            item_result,
            UpsertResult::Inserted { .. }
                | UpsertResult::Updated { .. }
                | UpsertResult::Duplicate { .. }
        ) {
            let mut retained = std::collections::HashSet::new();
            for block in &event.blocks {
                retained.insert(block.block_key.as_str());
                let inline_json;
                let target;
                let storage = match &block.storage {
                    HarnessContentBlockStorageV1::InlineText { text } => {
                        ContentBlockStorage::InlineText(text)
                    }
                    HarnessContentBlockStorageV1::InlineJson { value } => {
                        inline_json = serde_json::to_string(value)
                            .map_err(|error| LedgerError::InvalidEvent(error.to_string()))?;
                        ContentBlockStorage::InlineJson(&inline_json)
                    }
                    HarnessContentBlockStorageV1::Reference { target: value } => {
                        target = safe_target_from_protocol(value)?;
                        ContentBlockStorage::Reference(target)
                    }
                    HarnessContentBlockStorageV1::Artifact {
                        artifact_stream_key,
                    } => ContentBlockStorage::PendingArtifact(artifact_stream_key),
                };
                let metadata_json = block
                    .metadata
                    .as_ref()
                    .map(|value| serde_json::to_string(&value.0))
                    .transpose()
                    .map_err(|error| LedgerError::InvalidEvent(error.to_string()))?;
                let block_id =
                    content_block_id(conversation_id, &event.canonical_key, &block.block_key);
                content_blocks::upsert_content_block_in_transaction(
                    &transaction,
                    &ContentBlockMutation {
                        id: &block_id,
                        user_id: &user_id,
                        conversation_item_id: &item_id,
                        block_key: &block.block_key,
                        ordinal: block.ordinal,
                        content_model_version: block.content_model_version,
                        semantic_type: &block.semantic_type,
                        relation: block.relation.as_deref(),
                        label: block.label.as_deref(),
                        media_type: block.media_type.as_deref(),
                        revision: block.revision,
                        storage,
                        metadata_json: metadata_json.as_deref(),
                        complete: block.complete,
                        now,
                    },
                )?;
            }
            if !matches!(item_result, UpsertResult::Duplicate { .. }) {
                let mut statement = transaction.prepare(
                    "SELECT id,block_key FROM conversation_item_content_blocks \
                     WHERE conversation_item_id=?1",
                )?;
                let existing = statement
                    .query_map([&item_id], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                    })?
                    .collect::<Result<Vec<_>, _>>()?;
                drop(statement);
                for (block_id, block_key) in existing {
                    if !retained.contains(block_key.as_str()) {
                        transaction.execute(
                            "DELETE FROM conversation_item_content_blocks WHERE id=?1",
                            [block_id],
                        )?;
                    }
                }
                content_blocks::synchronize_artifact_links(&transaction, &item_id, now)?;
            }
            personal_memory_intake::enqueue_assistant_message(
                &transaction,
                &user_id,
                conversation_id,
                event,
                &item_result,
                now,
            );
            recompute_output_disposition(&transaction, &turn_id)?;
        }
        transaction.commit()?;
        Ok(())
    }
}
