use super::super::types::CatalogRow;

/// The stable secondary sort key. Never the token, which is random.
pub fn row_key(row: &CatalogRow) -> String {
    row.conversation_id
        .clone()
        .or_else(|| row.native_session_id.clone())
        .unwrap_or_default()
}
