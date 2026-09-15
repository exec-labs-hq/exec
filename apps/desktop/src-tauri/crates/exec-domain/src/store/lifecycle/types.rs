use serde::Serialize;

use super::super::migrations;

/// A non-sensitive snapshot of the local database's operational health.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreHealth {
    pub schema_version: i64,
    pub quick_check_ok: bool,
    pub foreign_key_violations: i64,
    pub searchable_items: i64,
    pub indexed_items: i64,
}

impl StoreHealth {
    pub fn is_healthy(&self) -> bool {
        self.schema_version == migrations::latest_version()
            && self.quick_check_ok
            && self.foreign_key_violations == 0
            && self.searchable_items == self.indexed_items
    }
}

/// Counts from a deliberate physical purge of already-tombstoned history.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetentionResult {
    pub conversation_ids: Vec<String>,
    pub conversations: u64,
    pub turns: u64,
    pub items: u64,
    pub evidence: u64,
    pub artifact_links: u64,
}
