/// Rows returned for one page of the inbox.
///
/// Deliberately small: the list is scanned, not read, so a row carries what a
/// line needs and nothing a page might want later.
pub const PAGE_LIMIT: usize = 50;

/// How many rows one workspace keeps.
///
/// Generous, because a row is tiny and history is occasionally the answer to
/// "when did this start". Bounded, because an inbox nobody prunes is a table
/// that grows for the lifetime of an install.
pub const RETAINED_ROWS: i64 = 500;

/// What a producer says. One shape for both paths: a single fact and a
/// reconciled condition are the same statement, made once or made repeatedly.
#[derive(Debug, Clone)]
pub struct NotificationWrite {
    pub kind: String,
    /// Identity of the statement. An alert keys on its subject so re-observing
    /// updates one row; an event includes a version or instant so a repeated
    /// pass writes once.
    pub dedupe_key: String,
    pub subject_kind: String,
    pub subject_id: String,
    /// Rows that collapse into one line, such as every task of one plan.
    pub group_key: Option<String>,
    pub project_id: Option<String>,
    pub reason_code: Option<String>,
    /// Ids and counts as JSON. Never prose, never paths, never command output:
    /// the sentence a person reads is built in the interface.
    pub params: String,
    pub item_count: i64,
    pub occurred_at_ms: i64,
}

/// One row, as every surface needs it.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationRecord {
    pub id: String,
    pub shape: String,
    pub source: String,
    pub kind: String,
    pub severity: String,
    pub subject_kind: String,
    pub subject_id: String,
    pub group_key: Option<String>,
    pub project_id: Option<String>,
    pub reason_code: Option<String>,
    pub params: String,
    pub item_count: i64,
    pub occurred_at_ms: i64,
    pub resolved_at_ms: Option<i64>,
    pub read_at_ms: Option<i64>,
}

/// The counts the chrome needs, resolved in one round trip.
///
/// `unread` and `open_by_source` are different questions and must never be
/// collapsed. Unread clears when somebody looks. Open clears when the problem
/// does. A single number pretending to be both is a badge that never reaches
/// zero, which is a badge people stop seeing.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationSummary {
    pub unread: i64,
    pub open_by_source: std::collections::HashMap<String, i64>,
}

/// Which slice of the inbox a surface is asking for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InboxFilter {
    /// Everything not dismissed.
    All,
    /// Open alerts that need somebody. What the "Needs action" tab shows.
    NeedsAction,
    /// One producer's rows, for the per-source tabs.
    Source,
}

/// Where a page of the inbox continues from.
#[derive(Debug, Clone)]
pub struct InboxCursor {
    pub occurred_at_ms: i64,
    pub id: String,
}
