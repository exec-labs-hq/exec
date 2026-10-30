//! `orchestration_status`: what an agent sees of its subtree, its parent, and its inbox.
//!
//! A read that moves nothing except the caller's own read cursor, and only to the
//! cursor it passed, so a call whose reply was lost can be repeated and gets the same answer.

use rusqlite::{params, Connection, TransactionBehavior};

use super::envelopes::envelopes;
use super::identity::{agent_by_path, agent_for_conversation, parent_of, Agent};
use super::inbox::{acknowledge_through, read_inbox, InboxPage};
use super::lease::holder;
use super::message_rows::{count_in_subtree, messages_in_subtree, MessageRow};
use super::status_roster::{children, digest, row_of, DigestRow, PageCursor, RosterRow};
use crate::orchestration::address::AgentPath;
use crate::orchestration::envelope::Envelope;
use crate::orchestration::refusal::ServiceRefusal;
use crate::store::{db_error, Store};

/// Rows a roster page holds, and the most one that is narrowed to a path and a state may hold.
pub const ROSTER_PAGE: i64 = 12;
pub const ROSTER_PAGE_MAX: i64 = 50;

#[derive(Debug, Clone, Default)]
pub struct StatusQuery {
    pub since: Option<i64>,
    pub path: Option<String>,
    pub state: Option<String>,
    pub page: Option<PageCursor>,
    pub roster: bool,
    pub inbox: bool,
    pub messages: bool,
    pub limit: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EnvelopePage {
    pub entries: Vec<Envelope>,
    pub unread: i64,
    pub has_more: bool,
    pub cursor: i64,
}

fn page_of(connection: &Connection, page: InboxPage) -> Result<EnvelopePage, String> {
    Ok(EnvelopePage {
        entries: envelopes(connection, &page.entries)?,
        unread: page.unread,
        has_more: page.has_more,
        cursor: page.cursor,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    pub me: RosterRow,
    pub parent: Option<RosterRow>,
    pub write_lease_holder: Option<String>,
    pub roster: Vec<RosterRow>,
    pub digest: Vec<DigestRow>,
    pub page: Option<PageCursor>,
    pub inbox: Option<EnvelopePage>,
    pub messages: Option<EnvelopePage>,
    pub omitted_roster_rows: i64,
    pub omitted_messages: i64,
    pub cursor: i64,
}

#[path = "status_adhoc.rs"]
pub mod status_adhoc;

impl Store {
    pub fn orchestration_status(
        &self,
        conversation_id: &str,
        query: &StatusQuery,
        now_ms: i64,
    ) -> Result<Status, ServiceRefusal> {
        let mut connection = self.lock_connection()?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_error)?;
        let status = status(&transaction, conversation_id, query, now_ms)?;
        transaction.commit().map_err(db_error)?;
        Ok(status)
    }
}

fn status(
    connection: &Connection,
    conversation_id: &str,
    query: &StatusQuery,
    now_ms: i64,
) -> Result<Status, ServiceRefusal> {
    let caller = agent_for_conversation(connection, conversation_id)?
        .ok_or_else(|| ServiceRefusal::new("not_found"))?;
    let limit = page_limit(query)?;
    if let Some(since) = query.since {
        check_history(connection, &caller, since)?;
    }
    let inbox = if query.inbox {
        let since = query.since.unwrap_or_default();
        let page = read_inbox(connection, &caller.worker_id, since, ROSTER_PAGE, now_ms)?;
        Some(page_of(connection, page)?)
    } else {
        if let Some(since) = query.since {
            acknowledge_through(connection, &caller.worker_id, since, now_ms)?;
        }
        None
    };
    let me = row_of(connection, &caller.worker_id, now_ms)?
        .ok_or_else(|| ServiceRefusal::new("not_found"))?;
    let parent = match parent_of(connection, &caller)? {
        Some(parent) => row_of(connection, &parent.worker_id, now_ms)?,
        None => None,
    };
    let mut status = Status {
        me,
        parent,
        write_lease_holder: holder(connection, &caller.worktree_key, now_ms)?.map(|h| h.path),
        roster: Vec::new(),
        digest: Vec::new(),
        page: None,
        cursor: inbox
            .as_ref()
            .map_or(query.since.unwrap_or(0), |page| page.cursor),
        inbox,
        messages: None,
        omitted_roster_rows: 0,
        omitted_messages: 0,
    };
    if query.roster {
        roster(connection, &caller, query, limit, now_ms, &mut status)?;
    }
    if query.messages {
        let (page, omitted) = audit(connection, &caller, query.since.unwrap_or_default())?;
        status.omitted_messages = omitted;
        status.messages = Some(page_of(connection, page)?);
    }
    Ok(status)
}

fn page_limit(query: &StatusQuery) -> Result<i64, ServiceRefusal> {
    let max = if query.path.is_some() && query.state.is_some() {
        ROSTER_PAGE_MAX
    } else {
        ROSTER_PAGE
    };
    match query.limit {
        None => Ok(ROSTER_PAGE.min(max)),
        Some(limit) if (1..=max).contains(&limit) => Ok(limit),
        Some(_) => Err(ServiceRefusal::invalid_argument("limit")),
    }
}

fn check_history(
    connection: &Connection,
    caller: &Agent,
    since: i64,
) -> Result<(), ServiceRefusal> {
    if since <= 0 {
        return Ok(());
    }
    let first: Option<i64> = connection
        .query_row(
            "SELECT MIN(run_seq) FROM orchestration_messages WHERE run_id = ?1",
            params![caller.run_id],
            |r| r.get(0),
        )
        .map_err(db_error)?;
    match first {
        Some(first) if since < first - 1 => {
            Err(ServiceRefusal::new("history_truncated").with("firstSeq", first))
        }
        _ => Ok(()),
    }
}

fn roster(
    connection: &Connection,
    caller: &Agent,
    query: &StatusQuery,
    limit: i64,
    now_ms: i64,
    status: &mut Status,
) -> Result<(), ServiceRefusal> {
    let base = match &query.path {
        None => caller.clone(),
        Some(path) => {
            let path =
                AgentPath::parse(path).map_err(|_| ServiceRefusal::invalid_argument("path"))?;
            if path != caller.path && !caller.path.is_ancestor_of(&path) {
                return Err(ServiceRefusal::new("not_your_descendant"));
            }
            agent_by_path(connection, &caller.run_id, &path)?
                .ok_or_else(|| ServiceRefusal::new("not_found"))?
        }
    };
    let narrowed = query.state.is_some();
    let rows = children(
        connection,
        &base.worker_id,
        query.state.as_deref(),
        query.page.as_ref(),
        limit + 1,
        now_ms,
    )?;
    if narrowed || (rows.len() as i64) <= limit {
        let more = rows.len() as i64 > limit;
        status.roster = rows.into_iter().take(limit as usize).collect();
        if more {
            status.page = status
                .roster
                .last()
                .map(|row| (row.created_ms, row.worker_id.clone()));
        }
        return Ok(());
    }
    status.digest = digest(connection, &base.worker_id, now_ms)?;
    status.omitted_roster_rows = status.digest.iter().map(|d| d.count).sum();
    Ok(())
}

fn audit(
    connection: &Connection,
    caller: &Agent,
    since: i64,
) -> Result<(InboxPage, i64), ServiceRefusal> {
    let mut entries: Vec<MessageRow> = messages_in_subtree(
        connection,
        &caller.run_id,
        caller.path.as_str(),
        since,
        ROSTER_PAGE + 1,
    )?;
    let has_more = entries.len() as i64 > ROSTER_PAGE;
    entries.truncate(ROSTER_PAGE as usize);
    let cursor = entries.last().map_or(since, |entry| entry.run_seq);
    let omitted = count_in_subtree(connection, &caller.run_id, caller.path.as_str(), cursor)?;
    Ok((
        InboxPage {
            entries,
            unread: 0,
            has_more,
            cursor,
        },
        omitted,
    ))
}

#[cfg(test)]
#[path = "status_tests.rs"]
mod status_tests;
