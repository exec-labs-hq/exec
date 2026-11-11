//! A short, read-only account of what each recent chat is doing, for the voice to speak from.
//!
//! Why: a person can ask "how is it going?" at any moment of a task that runs for hours, and may have
//! several chats going. The ledger already holds every item, forever, with each turn's state and times.
//! So the answer is derived from it on demand and never stored a second time: a copy would have its own
//! write paths to keep honest and could drift from the truth. One indexed read per chat measured under
//! 10 ms on a 3.8 GB ledger, so nothing here needs a cache.
//! The read runs on its own read-only connection (the database is in WAL mode), so it never queues behind
//! the writer lock that every ledger write holds: a status question is answered even during a long write.
//! Bounds: at most `CANDIDATES` chats are looked at and `MAX_LIMIT` returned; each text is clipped; the
//! recent steps are the last `RECENT_STEPS`. Nothing grows with the length of a task.
//! Honesty: an open turn the agent is not running (the app or engine restarted) has nothing running it,
//! so it is `Unknown`, never `Working`.

use super::voice_digest_model::{age, clip, step_label, NOTE_MAX, REQUEST_MAX};
use super::*;
use rusqlite::OpenFlags;

pub use super::voice_digest_model::{DigestPage, DigestQuery, DigestState, TaskDigest};

const CANDIDATES: i64 = 40;
const MAX_LIMIT: usize = 12;
const RECENT_STEPS: i64 = 5;

/// A chat's newest turn: id, start, end, terminal state, and the request that began it.
type LatestTurn = (String, i64, Option<i64>, Option<String>, Option<String>);

/// How long a status read waits on a locked file before giving up. The caller speaks a fallback then.
const READ_BUSY: std::time::Duration = std::time::Duration::from_millis(200);

/// The newest chats of one person, walked newest first by `conversations_user_recent_idx`.
pub(super) const CANDIDATE_SQL: &str = "SELECT c.id, c.title, c.harness_id, r.name, c.updated_at \
     FROM conversations AS c \
     JOIN threads AS t ON t.id = c.thread_id \
     LEFT JOIN repositories AS r ON r.id = t.repository_id \
     WHERE c.user_id = ?1 AND c.deleted_at IS NULL AND c.archived_at IS NULL \
       AND t.deleted_at IS NULL AND t.state = 'active' \
       AND EXISTS(SELECT 1 FROM conversation_turns AS x WHERE x.conversation_id = c.id) \
     ORDER BY c.updated_at DESC LIMIT ?2";

struct Candidate {
    id: String,
    title: String,
    harness_id: String,
    repository: Option<String>,
    updated_at: i64,
}

impl Store {
    /// Recent chats, open ones first, as the voice should describe them.
    pub fn recent_task_digests(&self, query: DigestQuery<'_>) -> Result<DigestPage, LedgerError> {
        let Some(path) = &self.path else {
            // An in-memory database has no file to open a second connection to.
            let guard = self.lock_connection().map_err(LedgerError::Database)?;
            return read_digests(&guard, &query);
        };
        if self.closed.load(std::sync::atomic::Ordering::Acquire) {
            return Err(LedgerError::Database("Exec is shutting down.".into()));
        }
        let reader = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        reader.busy_timeout(READ_BUSY)?;
        read_digests(&reader, &query)
    }
}

fn read_digests(
    connection: &Connection,
    query: &DigestQuery<'_>,
) -> Result<DigestPage, LedgerError> {
    let mut statement = connection.prepare_cached(CANDIDATE_SQL)?;
    let candidates = statement
        .query_map(params![query.user_id, CANDIDATES], |row| {
            Ok(Candidate {
                id: row.get(0)?,
                title: row.get(1)?,
                harness_id: row.get(2)?,
                repository: row.get(3)?,
                updated_at: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut tasks = Vec::new();
    for candidate in &candidates {
        if let Some(task) = digest_of(connection, candidate, query)? {
            tasks.push(task);
        }
    }
    tasks.sort_by_key(|task| (!task.state.is_open(), std::cmp::Reverse(task.updated_at)));
    let mut about_matched = true;
    if let Some(about) = query
        .about
        .map(|a| a.trim().to_lowercase())
        .filter(|a| !a.is_empty())
    {
        let matching: Vec<TaskDigest> = tasks
            .iter()
            .filter(|task| mentions(task, &about))
            .cloned()
            .collect();
        about_matched = !matching.is_empty();
        if about_matched {
            tasks = matching;
        }
    }
    tasks.truncate(query.limit.clamp(1, MAX_LIMIT));
    Ok(DigestPage {
        tasks,
        about_matched,
    })
}

fn mentions(task: &TaskDigest, about: &str) -> bool {
    [
        Some(&task.where_),
        Some(&task.title),
        Some(&task.agent),
        Some(&task.request),
        task.first_request.as_ref(),
    ]
    .into_iter()
    .flatten()
    .any(|field| field.to_lowercase().contains(about))
}

fn digest_of(
    connection: &Connection,
    candidate: &Candidate,
    query: &DigestQuery<'_>,
) -> Result<Option<TaskDigest>, LedgerError> {
    let turn: Option<LatestTurn> = connection
        .query_row(
            "SELECT t.id, t.started_at, t.completed_at, t.terminal_state, i.text_content \
             FROM conversation_turns AS t JOIN conversation_items AS i ON i.id = t.user_item_id \
             WHERE t.conversation_id = ?1 ORDER BY t.ordinal DESC LIMIT 1",
            params![candidate.id],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?;
    let Some((turn_id, started_at, completed_at, terminal, request)) = turn else {
        return Ok(None);
    };
    let request = clip(request.as_deref().unwrap_or(""), REQUEST_MAX);
    let first: Option<String> = connection
        .query_row(
            "SELECT i.text_content FROM conversation_turns AS t JOIN conversation_items AS i ON i.id = t.user_item_id \
             WHERE t.conversation_id = ?1 ORDER BY t.ordinal ASC LIMIT 1",
            params![candidate.id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    let first_request = first
        .map(|text| clip(&text, REQUEST_MAX))
        .filter(|text| !text.is_empty() && *text != request);
    let steps_done: i64 = connection.query_row(
        "SELECT COUNT(*) FROM conversation_items WHERE turn_id = ?1 AND kind = 'activity' AND deleted_at IS NULL",
        params![turn_id],
        |row| row.get(0),
    )?;
    let mut statement = connection.prepare_cached(
        "SELECT kind, payload_json FROM conversation_items \
         WHERE turn_id = ?1 AND kind IN ('activity','approval_request','question','error') AND deleted_at IS NULL \
         ORDER BY sequence DESC LIMIT ?2",
    )?;
    let newest_first = statement
        .query_map(params![turn_id, RECENT_STEPS], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let waiting = newest_first.first().map(|(kind, _)| kind.as_str());
    let recent_steps: Vec<String> = newest_first
        .iter()
        .rev()
        .map(|(kind, payload)| step_label(kind, payload.as_deref()))
        .collect();
    let last_activity: Option<i64> = connection
        .query_row(
            "SELECT created_at FROM conversation_items \
             WHERE conversation_id = ?1 AND turn_id = ?2 AND deleted_at IS NULL ORDER BY sequence DESC LIMIT 1",
            params![candidate.id, turn_id],
            |row| row.get(0),
        )
        .optional()?;
    let latest_note: Option<String> = connection
        .query_row(
            "SELECT text_content FROM conversation_items \
             WHERE turn_id = ?1 AND kind = 'assistant_message' AND deleted_at IS NULL ORDER BY sequence DESC LIMIT 1",
            params![turn_id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    let state = match terminal.as_deref() {
        Some("completed") => DigestState::Done,
        Some("failed") => DigestState::Failed,
        Some(_) => DigestState::Stopped,
        None if !query.running_conversations.contains(&candidate.id) => DigestState::Unknown,
        None => match waiting {
            Some("approval_request") => DigestState::NeedsApproval,
            Some("question") => DigestState::NeedsAnswer,
            _ => DigestState::Working,
        },
    };
    let (running_for, quiet_for, finished_ago) = match state {
        DigestState::Working | DigestState::NeedsApproval | DigestState::NeedsAnswer => (
            Some(age(query.now - started_at)),
            Some(age(
                query.now - last_activity.unwrap_or(started_at).max(started_at)
            )),
            None,
        ),
        DigestState::Unknown => (None, None, None),
        _ => (
            None,
            None,
            Some(age(query.now - completed_at.unwrap_or(started_at))),
        ),
    };
    Ok(Some(TaskDigest {
        conversation_id: candidate.id.clone(),
        where_: candidate
            .repository
            .as_deref()
            .map_or_else(|| "Tasks".to_string(), |name| clip(name, REQUEST_MAX)),
        title: clip(&candidate.title, REQUEST_MAX),
        agent: candidate.harness_id.replace('_', " "),
        request,
        first_request,
        state,
        started_ago: age(query.now - started_at),
        running_for,
        quiet_for,
        finished_ago,
        steps_done,
        recent_steps,
        latest_note: latest_note
            .map(|note| clip(&note, NOTE_MAX))
            .filter(|note| !note.is_empty()),
        updated_at: candidate.updated_at,
    }))
}
