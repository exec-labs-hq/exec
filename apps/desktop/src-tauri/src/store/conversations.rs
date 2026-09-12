//! Conversation browsing: the metadata-only list projection, its keyset
//! cursor, the last-known display-label cache, and deterministic titles.
//!
//! This module is deliberately separate from the transcript ledger. Browsing
//! saved conversations must never read transcript items, turns, tool bodies, or
//! artifacts: it answers "what conversations exist in this worktree" from one
//! bounded query, and the timeline is loaded only when a conversation is opened.

use rusqlite::{params, OptionalExtension, Row};
use serde::Serialize;
use unicode_segmentation::UnicodeSegmentation;

use super::ledger::LedgerError;
use super::Store;

/// The largest page this projection will ever return. The renderer asks for a
/// page size, but the store owns the bound so a renderer cannot request an
/// unbounded scan.
pub(crate) const CONVERSATION_PAGE_LIMIT: i64 = 50;

/// The longest durable derived title, in user-perceived characters.
///
/// This is the whole budget: an ellipsis added by truncation is counted inside
/// it, so no derived title can exceed this length.
const DERIVED_TITLE_LIMIT: usize = 48;

/// Manually chosen conversation names use the same compact bound as generated
/// labels, keeping tab and list navigation predictable.
pub(crate) const USER_TITLE_LIMIT: usize = 48;

/// Never break a derived title before this fraction of the limit when backing
/// off to a word boundary. Below it, a hard cut reads better than one word.
const DERIVED_TITLE_WORD_BREAK_FLOOR: usize = DERIVED_TITLE_LIMIT * 3 / 5;

/// The label key that names the coding agent itself rather than one of its
/// models. Mirrors the `harness_display_labels.model_id` default.
const AGENT_LABEL_KEY: &str = "";

/// What a conversation row says on its third line.
///
/// This is derived from durable evidence, never from a live process. A
/// conversation left in `working` by a crash has no open turn, so it reports
/// `Idle` rather than a state that outlived the process that owned it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ConversationListActivity {
    Working,
    Preparing,
    NeedsAttention,
    Idle,
}

/// One compact row in the Conversations list.
///
/// Native session identities, binding counts, worktree paths, and transcript
/// statistics are deliberately absent: they are internal mechanics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConversationListItem {
    pub conversation_id: String,
    pub title: String,
    pub agent_id: Option<String>,
    /// The last-known human label for the agent. `None` means Exec has never
    /// seen this agent's catalog, and the UI says so instead of showing an id.
    pub agent_display_name: Option<String>,
    pub model_id: Option<String>,
    pub model_display_name: Option<String>,
    pub activity: ConversationListActivity,
    pub updated_at: i64,
    /// True for the conversation this worktree's durable restore pointer holds.
    pub is_active: bool,
}

/// One cursor-stable page of conversation metadata.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConversationListPage {
    pub items: Vec<ConversationListItem>,
    /// Absent at the end of history. The value is opaque to the renderer and
    /// carries no authority: ownership is always re-derived from the caller.
    pub next_cursor: Option<String>,
}

/// One decoded keyset position in `(updated_at DESC, conversation_id DESC)`.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ConversationCursor {
    updated_at: i64,
    conversation_id: String,
}

const CURSOR_PREFIX: &str = "v1";
/// Conversation ids are UUIDs today. The bound only has to reject an obviously
/// malformed cursor before it reaches SQLite.
const CURSOR_ID_LIMIT: usize = 128;

impl ConversationCursor {
    fn encode(&self) -> String {
        format!(
            "{CURSOR_PREFIX}:{}:{}",
            self.updated_at, self.conversation_id
        )
    }

    /// Parse a renderer-supplied cursor. A malformed cursor is an error rather
    /// than a silent reset, so pagination cannot quietly repeat page one
    /// forever and hide the rest of a person's history.
    fn decode(value: &str) -> Result<Self, LedgerError> {
        let invalid = || LedgerError::InvalidEvent("conversation cursor is malformed".into());
        let mut parts = value.splitn(3, ':');
        if parts.next() != Some(CURSOR_PREFIX) {
            return Err(invalid());
        }
        let updated_at: i64 = parts
            .next()
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        let conversation_id = parts.next().ok_or_else(invalid)?;
        if conversation_id.is_empty() || conversation_id.len() > CURSOR_ID_LIMIT {
            return Err(invalid());
        }
        Ok(Self {
            updated_at,
            conversation_id: conversation_id.to_string(),
        })
    }
}

impl Store {
    /// Normalize the one-line title a person chose for a saved conversation.
    ///
    /// Tabs enforce the same bound for immediate feedback, but this native
    /// boundary owns it too so an IPC caller cannot write an invisible or
    /// unbounded label into the database.
    pub(crate) fn user_conversation_title(value: &str) -> Option<String> {
        let title = value.trim();
        (!title.is_empty()
            && !title.chars().any(char::is_control)
            && title.graphemes(true).count() <= USER_TITLE_LIMIT)
            .then(|| title.to_owned())
    }

    /// One metadata-only page of the conversations that belong to one worktree.
    ///
    /// Ordering is `(updated_at DESC, conversation_id DESC)` so the tie-breaker
    /// is stable when several conversations share a timestamp, and the cursor
    /// therefore cannot skip or repeat a row within one page sequence.
    ///
    /// The scope is one active worktree. A thread that is archiving or archived
    /// has left the active workspace, so its conversations leave this list even
    /// though their durable history remains readable wherever it is open.
    pub(crate) fn conversation_list_page(
        &self,
        user_id: &str,
        thread_id: &str,
        cursor: Option<&str>,
        limit: i64,
    ) -> Result<ConversationListPage, LedgerError> {
        let cursor = cursor.map(ConversationCursor::decode).transpose()?;
        let limit = limit.clamp(1, CONVERSATION_PAGE_LIMIT);
        let guard = self.lock_connection().map_err(LedgerError::Database)?;

        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.selected_model_id, \
                    conversation.state, \
                    conversation.binding_state, \
                    conversation.updated_at, \
                    agent_label.display_name, \
                    model_label.display_name, \
                    EXISTS( \
                      SELECT 1 FROM conversation_turns AS turn \
                      WHERE turn.conversation_id = conversation.id \
                        AND turn.terminal_state IS NULL \
                    ), \
                    thread.last_active_conversation_id IS NOT NULL \
                      AND thread.last_active_conversation_id = conversation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             LEFT JOIN harness_display_labels AS agent_label \
               ON agent_label.user_id = ?2 \
              AND agent_label.harness_id = conversation.harness_id \
              AND agent_label.model_id = ?3 \
             LEFT JOIN harness_display_labels AS model_label \
               ON model_label.user_id = ?2 \
              AND model_label.harness_id = conversation.harness_id \
              AND conversation.selected_model_id IS NOT NULL \
              AND conversation.selected_model_id <> ?3 \
              AND model_label.model_id = conversation.selected_model_id \
             WHERE conversation.thread_id = ?1 \
               AND conversation.user_id = ?2 \
               AND conversation.deleted_at IS NULL \
               AND thread.user_id = ?2 \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND ( \
                 ?4 IS NULL \
                 OR conversation.updated_at < ?4 \
                 OR (conversation.updated_at = ?4 AND conversation.id < ?5) \
               ) \
             ORDER BY conversation.updated_at DESC, conversation.id DESC \
             LIMIT ?6",
        )?;

        // One extra row answers "is there another page" without a second query
        // and without claiming a next page that does not exist.
        let mut items = statement
            .query_map(
                params![
                    thread_id,
                    user_id,
                    AGENT_LABEL_KEY,
                    cursor.as_ref().map(|cursor| cursor.updated_at),
                    cursor
                        .as_ref()
                        .map(|cursor| cursor.conversation_id.as_str()),
                    limit + 1,
                ],
                conversation_list_item_from_row,
            )?
            .collect::<Result<Vec<_>, _>>()?;

        let next_cursor = if items.len() as i64 > limit {
            items.truncate(limit as usize);
            items.last().map(|item| {
                ConversationCursor {
                    updated_at: item.updated_at,
                    conversation_id: item.conversation_id.clone(),
                }
                .encode()
            })
        } else {
            None
        };

        Ok(ConversationListPage { items, next_cursor })
    }

    /// Metadata for sessions the current Harness Host epoch says are live.
    ///
    /// The supplied identities come from the bridge's binding-generation
    /// registry, not from conversation history or the thread restore pointer.
    /// Each lookup is ownership- and thread-scoped, and the one prepared query
    /// is reused for the bounded set of sessions the current Host knows about.
    pub(crate) fn conversation_list_items_for_sessions(
        &self,
        user_id: &str,
        thread_id: &str,
        session_ids: &[String],
    ) -> Result<Vec<ConversationListItem>, LedgerError> {
        if session_ids.is_empty() {
            return Ok(Vec::new());
        }
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.selected_model_id, \
                    conversation.state, \
                    conversation.binding_state, \
                    conversation.updated_at, \
                    agent_label.display_name, \
                    model_label.display_name, \
                    EXISTS( \
                      SELECT 1 FROM conversation_turns AS turn \
                      WHERE turn.conversation_id = conversation.id \
                        AND turn.terminal_state IS NULL \
                    ), \
                    thread.last_active_conversation_id IS NOT NULL \
                      AND thread.last_active_conversation_id = conversation.id \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             LEFT JOIN harness_display_labels AS agent_label \
               ON agent_label.user_id = ?2 \
              AND agent_label.harness_id = conversation.harness_id \
              AND agent_label.model_id = ?3 \
             LEFT JOIN harness_display_labels AS model_label \
               ON model_label.user_id = ?2 \
              AND model_label.harness_id = conversation.harness_id \
              AND conversation.selected_model_id IS NOT NULL \
              AND conversation.selected_model_id <> ?3 \
              AND model_label.model_id = conversation.selected_model_id \
             WHERE conversation.thread_id = ?1 \
               AND conversation.user_id = ?2 \
               AND conversation.id = ?4 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND conversation.binding_state = 'active' \
               AND conversation.state NOT IN ('failed', 'closed') \
               AND thread.user_id = ?2 \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active'",
        )?;
        let mut items = Vec::with_capacity(session_ids.len());
        for session_id in session_ids {
            let item = statement
                .query_row(
                    params![thread_id, user_id, AGENT_LABEL_KEY, session_id],
                    conversation_list_item_from_row,
                )
                .optional()?;
            if let Some(item) = item {
                items.push(item);
            }
        }
        Ok(items)
    }

    /// Remember the human labels an agent inventory or model catalog reported
    /// for one signed-in person.
    ///
    /// Labels are refreshed opportunistically while an agent is reachable so a
    /// later offline, signed-out, or uninstalled agent still renders a name.
    /// They are scoped to the account that observed them because an adapter may
    /// report account-specific aliases or deployment names.
    /// The write is one small upsert batch that never blocks a UI command on a
    /// network or process boundary.
    pub(crate) fn record_harness_display_labels(
        &self,
        user_id: &str,
        labels: &[HarnessDisplayLabel<'_>],
        now: i64,
    ) -> Result<(), LedgerError> {
        if labels.is_empty() {
            return Ok(());
        }
        let mut guard = self.lock_connection().map_err(LedgerError::Database)?;
        let transaction = guard.transaction()?;
        {
            let mut statement = transaction.prepare_cached(
                "INSERT INTO harness_display_labels( \
                   user_id, harness_id, model_id, display_name, updated_at \
                 ) VALUES(?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(user_id, harness_id, model_id) DO UPDATE SET \
                   display_name = excluded.display_name, \
                   updated_at = excluded.updated_at \
                 WHERE harness_display_labels.display_name <> excluded.display_name",
            )?;
            for label in labels {
                if label.harness_id.is_empty() || label.display_name.is_empty() {
                    continue;
                }
                statement.execute(params![
                    user_id,
                    label.harness_id,
                    label.model_id.unwrap_or(AGENT_LABEL_KEY),
                    label.display_name,
                    now,
                ])?;
            }
        }
        transaction.commit()?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Agent sessions
    //
    // Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
    //
    // These three queries exist because the Agent sessions surface merges what
    // Exec owns with what providers own, joined on the native session identity
    // Exec already records. They read and write the same `conversations` row
    // the chat lifecycle owns: there is deliberately no second table, because a
    // catalog of sessions Exec does not own would be a permanent
    // reconciliation obligation for data that can change behind it.
    // -----------------------------------------------------------------------

    /// Every durable conversation in one repository family, newest first.
    ///
    /// Scoped to the repository rather than one worktree, because the surface
    /// groups a repository and its linked worktrees. The bound is the caller's
    /// snapshot budget, so a repository with a very long history cannot make
    /// this query unbounded.
    ///
    /// One extra row is read beyond the limit and then dropped. Without it,
    /// a repository holding exactly the budget in conversations was
    /// indistinguishable from one holding twice that, and the surface would
    /// have claimed a complete list while quietly hiding the rest.
    pub(crate) fn agent_session_conversations(
        &self,
        user_id: &str,
        repository_id: &str,
        limit: i64,
    ) -> Result<(Vec<AgentSessionConversationRow>, bool), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.thread_id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.native_session_id, \
                    conversation.updated_at \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             WHERE conversation.user_id = ?1 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND EXISTS( \
                 SELECT 1 FROM conversation_items AS item \
                 WHERE item.conversation_id = conversation.id \
                   AND item.deleted_at IS NULL) \
               AND thread.user_id = ?1 \
               AND thread.repository_id = ?2 \
               AND thread.kind = 'repository' \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND repository.user_id = ?1 \
               AND repository.deleted_at IS NULL \
             ORDER BY conversation.updated_at DESC, conversation.id DESC \
             LIMIT ?3",
        )?;
        let limit = limit.clamp(1, 5_000);
        let mut rows = statement
            .query_map(params![user_id, repository_id, limit + 1], |row| {
                Ok(AgentSessionConversationRow {
                    conversation_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    title: row.get(2)?,
                    harness_id: row.get(3)?,
                    native_session_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let truncated = rows.len() as i64 > limit;
        rows.truncate(limit as usize);
        Ok((rows, truncated))
    }

    /// Every durable conversation across the user's active repository
    /// worktrees, newest first.
    ///
    /// This is the All Projects companion to
    /// [`Self::agent_session_conversations`]. Tombstoned repositories and
    /// their conversations stay absent: observing external local history must
    /// never resurrect durable Exec state that the person deleted.
    pub(crate) fn all_agent_session_conversations(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<(Vec<AgentSessionConversationRow>, bool), LedgerError> {
        let guard = self.lock_connection().map_err(LedgerError::Database)?;
        let mut statement = guard.prepare(
            "SELECT conversation.id, \
                    conversation.thread_id, \
                    conversation.title, \
                    conversation.harness_id, \
                    conversation.native_session_id, \
                    conversation.updated_at \
             FROM conversations AS conversation \
             JOIN threads AS thread ON thread.id = conversation.thread_id \
             JOIN repositories AS repository ON repository.id = thread.repository_id \
             WHERE conversation.user_id = ?1 \
               AND conversation.deleted_at IS NULL \
               AND conversation.archived_at IS NULL \
               AND EXISTS( \
                 SELECT 1 FROM conversation_items AS item \
                 WHERE item.conversation_id = conversation.id \
                   AND item.deleted_at IS NULL) \
               AND thread.user_id = ?1 \
               AND thread.kind = 'repository' \
               AND thread.deleted_at IS NULL \
               AND thread.state = 'active' \
               AND repository.user_id = ?1 \
               AND repository.deleted_at IS NULL \
             ORDER BY conversation.updated_at DESC, conversation.id DESC \
             LIMIT ?2",
        )?;
        let limit = limit.clamp(1, 5_000);
        let mut rows = statement
            .query_map(params![user_id, limit + 1], |row| {
                Ok(AgentSessionConversationRow {
                    conversation_id: row.get(0)?,
                    thread_id: row.get(1)?,
                    title: row.get(2)?,
                    harness_id: row.get(3)?,
                    native_session_id: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let truncated = rows.len() as i64 > limit;
        rows.truncate(limit as usize);
        Ok((rows, truncated))
    }
}

/// One durable Exec conversation, for the Agent sessions merge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AgentSessionConversationRow {
    pub conversation_id: String,
    pub thread_id: String,
    pub title: String,
    pub harness_id: String,
    pub native_session_id: Option<String>,
    pub updated_at: i64,
}

fn conversation_list_item_from_row(row: &Row<'_>) -> rusqlite::Result<ConversationListItem> {
    let agent_id: String = row.get(2)?;
    let model_id: Option<String> = row.get(3)?;
    let state: String = row.get(4)?;
    let binding_state: String = row.get(5)?;
    let has_open_turn: bool = row.get::<_, i64>(9)? == 1;
    Ok(ConversationListItem {
        conversation_id: row.get(0)?,
        title: row.get(1)?,
        agent_display_name: row.get(7)?,
        agent_id: (!agent_id.is_empty()).then_some(agent_id),
        model_display_name: row.get(8)?,
        model_id: model_id.filter(|model_id| !model_id.is_empty()),
        activity: conversation_activity(&state, &binding_state, has_open_turn),
        updated_at: row.get(6)?,
        is_active: row.get::<_, i64>(10)? == 1,
    })
}

/// One agent or model label to remember.
#[derive(Debug, Clone, Copy)]
pub(crate) struct HarnessDisplayLabel<'a> {
    pub harness_id: &'a str,
    /// `None` labels the agent itself.
    pub model_id: Option<&'a str>,
    pub display_name: &'a str,
}

pub(crate) fn conversation_activity(
    state: &str,
    binding_state: &str,
    has_open_turn: bool,
) -> ConversationListActivity {
    if binding_state == "quarantined" || state == "failed" {
        return ConversationListActivity::NeedsAttention;
    }
    if state == "creating" {
        return ConversationListActivity::Preparing;
    }
    if has_open_turn && state == "waiting" {
        return ConversationListActivity::NeedsAttention;
    }
    if has_open_turn && state == "working" {
        return ConversationListActivity::Working;
    }
    ConversationListActivity::Idle
}

/// Derive a bounded, Unicode-safe title from the first committed user task.
///
/// Returns `None` when the task carries no title-worthy text, so a conversation
/// keeps its placeholder instead of gaining an empty or whitespace-only name.
///
/// Length is measured and cut in grapheme clusters, which is what a person
/// perceives as one character. Cutting on code points would split a flag, a
/// family emoji, or an accented letter. The ellipsis a truncation adds is
/// counted inside [`DERIVED_TITLE_LIMIT`], and a word boundary is preferred
/// when one exists close enough to the cut.
pub(crate) fn derive_conversation_title(text: &str) -> Option<String> {
    // Normalize before measuring, and stop one grapheme past the budget: that
    // is all the evidence truncation needs, so a megabyte-long task is never
    // copied in full to derive a title.
    let mut normalized = String::new();
    let mut length = 0usize;
    let mut pending_space = false;
    for grapheme in text.graphemes(true) {
        if grapheme
            .chars()
            .all(|c| c.is_whitespace() || c.is_control())
        {
            // Control characters would render as invisible garbage in a label.
            pending_space = !normalized.is_empty();
            continue;
        }
        if pending_space {
            normalized.push(' ');
            length += 1;
            pending_space = false;
        }
        normalized.push_str(grapheme);
        length += 1;
        if length > DERIVED_TITLE_LIMIT {
            break;
        }
    }
    if normalized.is_empty() {
        return None;
    }
    if length <= DERIVED_TITLE_LIMIT {
        return Some(normalized);
    }

    // One grapheme of the budget belongs to the ellipsis.
    let head = take_graphemes(&normalized, DERIVED_TITLE_LIMIT - 1);
    let head = match head.rfind(' ') {
        Some(space) if head[..space].graphemes(true).count() >= DERIVED_TITLE_WORD_BREAK_FLOOR => {
            &head[..space]
        }
        _ => head,
    };
    let head = head.trim_end();
    if head.is_empty() {
        return None;
    }
    Some(format!("{head}\u{2026}"))
}

/// The prefix of `value` holding at most `count` grapheme clusters.
fn take_graphemes(value: &str, count: usize) -> &str {
    match value.grapheme_indices(true).nth(count) {
        Some((index, _)) => &value[..index],
        None => value,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Titles are budgeted in user-perceived characters, ellipsis included.
    fn title_length(title: &str) -> usize {
        title.graphemes(true).count()
    }

    #[test]
    fn a_short_task_becomes_its_own_title() {
        assert_eq!(
            derive_conversation_title("Fix request admission"),
            Some("Fix request admission".to_string())
        );
    }

    #[test]
    fn whitespace_and_control_characters_collapse() {
        assert_eq!(
            derive_conversation_title("  Fix\n\trequest\u{0007} admission  "),
            Some("Fix request admission".to_string())
        );
    }

    #[test]
    fn an_empty_task_derives_no_title() {
        assert_eq!(derive_conversation_title("   \n\t "), None);
        assert_eq!(derive_conversation_title(""), None);
    }

    #[test]
    fn a_long_task_is_bounded_and_breaks_on_a_word() {
        let title = derive_conversation_title(
            "Investigate why the durable transcript ledger keeps reporting a stale working state after a crash",
        )
        .unwrap();
        assert!(title_length(&title) <= DERIVED_TITLE_LIMIT, "{title}");
        assert!(title.ends_with('\u{2026}'));
        assert!(!title.contains("  "));
        assert!(title.starts_with("Investigate why the durable transcript ledger"));
    }

    #[test]
    fn truncation_cuts_on_grapheme_clusters_and_keeps_whole_emoji() {
        // A run of family emoji forces a cut inside a joined sequence.
        let family = "\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}";
        let title = derive_conversation_title(&family.repeat(20)).unwrap();
        let body = title.trim_end_matches('\u{2026}');
        assert!(!body.ends_with('\u{200D}'), "{title}");
        assert_eq!(
            body.matches(family).count(),
            body.graphemes(true).count(),
            "every retained family emoji is whole"
        );

        // Flags are pairs of regional indicators. A cut keeps whole flags and
        // drops only an unpaired half, never the flags before it.
        let title = derive_conversation_title(&"\u{1F1EF}\u{1F1F5}".repeat(80)).unwrap();
        let body = title.trim_end_matches('\u{2026}');
        assert_eq!(
            body.matches('\u{1F1EF}').count(),
            body.matches('\u{1F1F5}').count(),
            "no half flag survives truncation"
        );
        assert_eq!(body.graphemes(true).count(), DERIVED_TITLE_LIMIT - 1);

        let title = derive_conversation_title(&"e\u{0301}".repeat(80)).unwrap();
        let body = title.trim_end_matches('\u{2026}');
        assert!(
            body.ends_with('\u{0301}'),
            "a combining mark stays with the letter it modifies"
        );
        assert_eq!(body.graphemes(true).count(), DERIVED_TITLE_LIMIT - 1);
    }

    #[test]
    fn a_single_long_word_is_cut_within_the_declared_budget() {
        let title = derive_conversation_title(&"a".repeat(400)).unwrap();
        assert_eq!(title_length(&title), DERIVED_TITLE_LIMIT);
        assert!(title.ends_with('\u{2026}'));
    }

    #[test]
    fn cursors_round_trip_and_reject_malformed_input() {
        let cursor = ConversationCursor {
            updated_at: 1_762_000_000,
            conversation_id: "conversation-1".into(),
        };
        assert_eq!(
            ConversationCursor::decode(&cursor.encode()).unwrap(),
            cursor
        );
        for malformed in ["", "v0:1:a", "v1:notanumber:a", "v1:1:", "v1:1"] {
            assert!(
                ConversationCursor::decode(malformed).is_err(),
                "{malformed} must be rejected"
            );
        }
    }

    #[test]
    fn activity_is_derived_from_durable_evidence() {
        assert_eq!(
            conversation_activity("working", "active", true),
            ConversationListActivity::Working
        );
        assert_eq!(
            conversation_activity("waiting", "active", true),
            ConversationListActivity::NeedsAttention,
            "a real approval or question must reach the workspace as needs input"
        );
        // A crash leaves `working` behind with no open turn. The row must not
        // claim work that no process is doing.
        assert_eq!(
            conversation_activity("working", "active", false),
            ConversationListActivity::Idle
        );
        assert_eq!(
            conversation_activity("creating", "active", false),
            ConversationListActivity::Preparing
        );
        assert_eq!(
            conversation_activity("failed", "active", false),
            ConversationListActivity::NeedsAttention
        );
        assert_eq!(
            conversation_activity("ready", "quarantined", true),
            ConversationListActivity::NeedsAttention
        );
        assert_eq!(
            conversation_activity("idle", "active", false),
            ConversationListActivity::Idle
        );
    }

    #[test]
    fn current_epoch_session_lookup_ignores_history_order_and_restore_selection() {
        let store = crate::store::tests::store_with_conversation();

        let items = store
            .conversation_list_items_for_sessions("user-1", "thread-1", &["conversation-1".into()])
            .unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].conversation_id, "conversation-1");
        assert!(
            !items[0].is_active,
            "the restore pointer is intentionally independent from Host liveness"
        );

        assert!(store
            .conversation_list_items_for_sessions(
                "another-user",
                "thread-1",
                &["conversation-1".into()],
            )
            .unwrap()
            .is_empty());
        assert!(store
            .conversation_list_items_for_sessions(
                "user-1",
                "another-thread",
                &["conversation-1".into()],
            )
            .unwrap()
            .is_empty());
    }
}
