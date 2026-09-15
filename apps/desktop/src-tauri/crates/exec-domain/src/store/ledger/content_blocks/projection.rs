use rusqlite::{params_from_iter, Connection, Row};

use super::super::{LedgerError, LedgerItem};
use super::types::{LedgerContentBlock, LedgerContentBlockStorage, SafeTarget};

pub fn attach_content_blocks(
    connection: &Connection,
    items: &mut [LedgerItem],
) -> Result<(), LedgerError> {
    const MAX_BLOCKS_PER_ITEM: i64 = 64;
    let item_indexes = items
        .iter()
        .enumerate()
        .map(|(index, item)| (item.id.clone(), index))
        .collect::<std::collections::HashMap<_, _>>();
    let ids = item_indexes.keys().map(String::as_str).collect::<Vec<_>>();
    for chunk in ids.chunks(400) {
        let placeholders = std::iter::repeat_n("?", chunk.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT conversation_item_id,id,block_key,ordinal,content_model_version,semantic_type, \
                    relation,label,media_type,revision,storage_kind,inline_text,inline_json, \
                    reference_json,artifact_id,metadata_json,complete,content_sha256,byte_count, \
                    total_blocks \
             FROM ( \
               SELECT conversation_item_content_blocks.*, \
                      COUNT(*) OVER (PARTITION BY conversation_item_id) AS total_blocks, \
                      ROW_NUMBER() OVER (PARTITION BY conversation_item_id ORDER BY ordinal,id) AS block_number \
               FROM conversation_item_content_blocks \
               WHERE conversation_item_id IN ({placeholders}) \
             ) \
             WHERE block_number <= {MAX_BLOCKS_PER_ITEM} \
             ORDER BY conversation_item_id,ordinal,id"
        );
        let mut statement = connection.prepare(&sql)?;
        let rows = statement.query_map(params_from_iter(chunk.iter()), |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(19)?,
                decode_content_block(row, 1)?,
            ))
        })?;
        for row in rows {
            let (item_id, total_blocks, block) = row?;
            if let Some(index) = item_indexes.get(item_id.as_str()) {
                items[*index].content_blocks.push(block);
                items[*index].content_blocks_truncated = total_blocks > MAX_BLOCKS_PER_ITEM;
            }
        }
    }
    Ok(())
}

pub fn decode_content_block(row: &Row<'_>, start: usize) -> rusqlite::Result<LedgerContentBlock> {
    let storage_kind: String = row.get(start + 9)?;
    let storage = match storage_kind.as_str() {
        "inline_text" => LedgerContentBlockStorage::InlineText {
            text: row.get(start + 10)?,
        },
        "inline_json" => LedgerContentBlockStorage::InlineJson {
            value: parse_json_column(row.get::<_, String>(start + 11)?)?,
        },
        "artifact" => match row.get::<_, Option<String>>(start + 13)? {
            Some(artifact_id) => LedgerContentBlockStorage::Artifact { artifact_id },
            None => LedgerContentBlockStorage::Reference {
                target: SafeTarget::Unavailable,
            },
        },
        "reference" => LedgerContentBlockStorage::Reference {
            target: parse_json_column(row.get::<_, String>(start + 12)?)?,
        },
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    Ok(LedgerContentBlock {
        id: row.get(start)?,
        block_key: row.get(start + 1)?,
        ordinal: row.get(start + 2)?,
        content_model_version: row.get(start + 3)?,
        semantic_type: row.get(start + 4)?,
        relation: row.get(start + 5)?,
        label: row.get(start + 6)?,
        media_type: row.get(start + 7)?,
        revision: row.get(start + 8)?,
        storage,
        metadata: row
            .get::<_, Option<String>>(start + 14)?
            .map(parse_json_column)
            .transpose()?,
        complete: row.get::<_, i64>(start + 15)? == 1,
        content_sha256: row.get(start + 16)?,
        byte_count: row.get(start + 17)?,
    })
}

fn parse_json_column<T: serde::de::DeserializeOwned>(json: String) -> rusqlite::Result<T> {
    serde_json::from_str(&json).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}
