use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Params};
use serde::{Deserialize, Serialize};

const MIGRATION_V1: &str = r#"
CREATE TABLE users(
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL DEFAULT '',
  given_name TEXT NOT NULL DEFAULT '',
  family_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  locale TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE projects(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  remote_url TEXT,
  origin TEXT NOT NULL CHECK(origin IN ('local', 'github', 'scaffold')),
  color TEXT,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  path TEXT NOT NULL,
  base_branch TEXT NOT NULL
);
CREATE INDEX projects_user_idx ON projects(user_id, deleted_at, updated_at);

CREATE TABLE threads(
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0,
  last_active INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  branch TEXT NOT NULL,
  worktree_path TEXT NOT NULL
);
CREATE INDEX threads_project_idx ON threads(project_id, deleted_at, last_active);

CREATE TABLE conversations(
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX conversations_thread_idx ON conversations(thread_id, deleted_at, updated_at);

CREATE TABLE messages(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  turn_id INTEGER,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX messages_conversation_idx ON messages(conversation_id, seq);
"#;

const MIGRATION_V3: &str = r#"
ALTER TABLE projects RENAME TO repositories;
ALTER TABLE threads RENAME COLUMN project_id TO repository_id;
DROP INDEX projects_user_idx;
DROP INDEX threads_project_idx;
CREATE INDEX repositories_user_idx ON repositories(user_id, deleted_at, updated_at);
CREATE INDEX threads_repository_idx ON threads(repository_id, deleted_at, last_active);
"#;

const MIGRATION_V2: &str = r#"
CREATE TABLE tool_calls(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  message_id TEXT REFERENCES messages(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  tool_call_id TEXT,
  name TEXT NOT NULL,
  args_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX tool_calls_conversation_idx ON tool_calls(conversation_id, created_at);

CREATE TABLE tool_results(
  id TEXT PRIMARY KEY,
  tool_call_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  ok INTEGER NOT NULL,
  summary TEXT,
  raw_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX tool_results_conversation_idx ON tool_results(conversation_id, created_at);

CREATE TABLE events(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  turn_id INTEGER,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX events_conversation_seq_idx ON events(conversation_id, seq);
"#;

const MIGRATION_V4: &str = r#"
ALTER TABLE threads ADD COLUMN state TEXT NOT NULL DEFAULT 'active'
  CHECK(state IN ('active', 'archiving', 'archived'));
ALTER TABLE threads ADD COLUMN archive_commit TEXT;
ALTER TABLE threads ADD COLUMN archived_at INTEGER;
CREATE INDEX threads_active_idx ON threads(user_id, repository_id, state, deleted_at, last_active);
"#;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub id: String,
    pub name: String,
    pub path: String,
    pub base_branch: String,
    pub origin: String,
    pub remote_url: Option<String>,
    pub color: Option<String>,
    pub avatar_url: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Thread {
    pub id: String,
    pub repository_id: String,
    pub title: String,
    pub branch: String,
    pub worktree_path: String,
    pub last_active: i64,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub state: String,
    pub archive_commit: Option<String>,
    pub archived_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStore {
    pub version: i64,
    pub repositories: Vec<Repository>,
    pub threads: Vec<Thread>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    pub thread_id: String,
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub turn_id: Option<i64>,
    pub seq: i64,
    pub role: String,
    pub content: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub message_id: Option<String>,
    pub tool_call_id: Option<String>,
    pub name: String,
    pub args_json: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolResult {
    pub id: String,
    pub tool_call_id: String,
    pub ok: bool,
    pub summary: Option<String>,
    pub raw_json: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredEvent {
    pub id: String,
    pub turn_id: Option<i64>,
    pub seq: i64,
    #[serde(rename = "type")]
    pub event_type: String,
    pub payload_json: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationHistory {
    pub conversation: Conversation,
    pub messages: Vec<Message>,
    pub tool_calls: Vec<ToolCall>,
    pub tool_results: Vec<ToolResult>,
    pub events: Vec<StoredEvent>,
}

// These write DTOs are consumed by the sidecar persistence tap in T28. Keeping
// them here now lets the migration test exercise the exact future write path.
#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct NewConversation<'a> {
    pub id: &'a str,
    pub thread_id: &'a str,
    pub user_id: &'a str,
    pub title: &'a str,
    pub now: i64,
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub struct NewMessage<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub user_id: &'a str,
    pub turn_id: Option<i64>,
    pub seq: i64,
    pub role: &'a str,
    pub content: &'a str,
    pub now: i64,
}

#[derive(Debug, Clone)]
pub struct NewToolCall<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub message_id: Option<&'a str>,
    pub user_id: &'a str,
    pub tool_call_id: Option<&'a str>,
    pub name: &'a str,
    pub args_json: Option<&'a str>,
    pub now: i64,
}

#[derive(Debug, Clone)]
pub struct NewToolResult<'a> {
    pub id: &'a str,
    pub tool_call_id: &'a str,
    pub conversation_id: &'a str,
    pub user_id: &'a str,
    pub ok: bool,
    pub summary: Option<&'a str>,
    pub raw_json: Option<&'a str>,
    pub now: i64,
}

#[derive(Debug, Clone)]
pub struct NewEvent<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub user_id: &'a str,
    pub turn_id: Option<i64>,
    pub seq: i64,
    pub event_type: &'a str,
    pub payload_json: Option<&'a str>,
    pub now: i64,
}

/// The desktop host is the sole SQLite writer. A mutex gives Tauri commands a
/// small, explicit serialization point while WAL keeps read transactions cheap.
pub struct Store {
    connection: Mutex<Connection>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let connection = Connection::open(path).map_err(db_error)?;
        Self::from_connection(connection)
    }

    #[cfg(test)]
    pub(crate) fn open_in_memory() -> Result<Self, String> {
        Self::from_connection(Connection::open_in_memory().map_err(db_error)?)
    }

    fn from_connection(connection: Connection) -> Result<Self, String> {
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(db_error)?;
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .map_err(db_error)?;
        connection
            .pragma_update(None, "journal_mode", "WAL")
            .map_err(db_error)?;
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS schema_migrations( \
                   version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL \
                 );",
            )
            .map_err(db_error)?;

        let version = connection
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(db_error)?;
        for (migration_version, sql) in [
            (1, MIGRATION_V1),
            (2, MIGRATION_V2),
            (3, MIGRATION_V3),
            (4, MIGRATION_V4),
        ] {
            if version >= migration_version {
                continue;
            }
            let transaction = connection.unchecked_transaction().map_err(db_error)?;
            transaction.execute_batch(sql).map_err(db_error)?;
            transaction
                .execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES(?1, ?2)",
                    params![migration_version, chrono::Utc::now().timestamp()],
                )
                .map_err(db_error)?;
            transaction.commit().map_err(db_error)?;
        }

        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn upsert_user(&self, user: &crate::auth::PublicUser) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO users( \
                   id,email,email_verified,display_name,given_name,family_name,avatar_url,locale,updated_at,last_seen_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9) \
                 ON CONFLICT(id) DO UPDATE SET \
                   email=excluded.email,email_verified=excluded.email_verified, \
                   display_name=excluded.display_name,given_name=excluded.given_name, \
                   family_name=excluded.family_name,avatar_url=excluded.avatar_url, \
                   locale=excluded.locale,updated_at=excluded.updated_at,last_seen_at=excluded.last_seen_at",
                params![
                    user.id,
                    user.email,
                    user.email_verified,
                    user.display_name,
                    user.given_name,
                    user.family_name,
                    user.avatar_url,
                    user.locale,
                    now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    // Example: T4 registers `/Users/me/code/exec`, then persists that absolute
    // path here. The path is machine-local; sync copies only portable metadata.
    pub fn insert_repository(&self, user_id: &str, repository: &Repository) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO repositories( \
                   id,user_id,name,remote_url,origin,color,avatar_url,created_at,updated_at,path,base_branch \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
                params![
                    repository.id,
                    user_id,
                    repository.name,
                    repository.remote_url,
                    repository.origin,
                    repository.color,
                    repository.avatar_url,
                    repository.created_at,
                    repository.updated_at,
                    repository.path,
                    repository.base_branch
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn insert_thread(&self, user_id: &str, thread: &Thread) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO threads( \
                   id,repository_id,user_id,title,pinned,last_active,created_at,updated_at,branch,worktree_path,state,archive_commit,archived_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
                params![
                    thread.id,
                    thread.repository_id,
                    user_id,
                    thread.title,
                    thread.pinned,
                    thread.last_active,
                    thread.created_at,
                    thread.updated_at,
                    thread.branch,
                    thread.worktree_path,
                    thread.state,
                    thread.archive_commit,
                    thread.archived_at
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn ensure_conversation(
        &self,
        user_id: &str,
        session_id: &str,
        worktree_path: &str,
        title: &str,
    ) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let canonical_worktree = Path::new(worktree_path)
            .canonicalize()
            .map_err(|_| "thread worktree is unavailable".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT id,worktree_path FROM threads \
                 WHERE user_id=?1 AND deleted_at IS NULL AND state='active'",
            )
            .map_err(db_error)?;
        let candidates = statement
            .query_map([user_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        drop(statement);
        let thread_id = candidates
            .into_iter()
            .find_map(|(id, candidate)| {
                Path::new(&candidate)
                    .canonicalize()
                    .ok()
                    .filter(|path| path == &canonical_worktree)
                    .map(|_| id)
            })
            .ok_or_else(|| "unknown thread worktree".to_string())?;
        let existing_owner = connection
            .query_row(
                "SELECT user_id,thread_id,deleted_at FROM conversations WHERE id=?1",
                [session_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<i64>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(db_error)?;
        match existing_owner {
            Some((owner_id, existing_thread_id, deleted_at)) => {
                if owner_id != user_id || existing_thread_id != thread_id {
                    return Err("conversation id belongs to another workspace".into());
                }
                if deleted_at.is_some() {
                    return Err("conversation is deleted".into());
                }
                connection
                    .execute(
                        "UPDATE conversations SET title=?1,updated_at=?2 \
                         WHERE id=?3 AND user_id=?4 AND deleted_at IS NULL",
                        params![title, now, session_id, user_id],
                    )
                    .map_err(db_error)?;
            }
            None => {
                connection
                    .execute(
                        "INSERT INTO conversations(id,thread_id,user_id,title,created_at,updated_at) \
                         VALUES(?1,?2,?3,?4,?5,?5)",
                        params![session_id, thread_id, user_id, title, now],
                    )
                    .map_err(db_error)?;
            }
        }
        Ok(())
    }

    #[allow(dead_code)]
    pub fn insert_conversation(&self, conversation: NewConversation<'_>) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO conversations( \
                   id,thread_id,user_id,title,created_at,updated_at \
                 ) VALUES(?1,?2,?3,?4,?5,?5)",
                params![
                    conversation.id,
                    conversation.thread_id,
                    conversation.user_id,
                    conversation.title,
                    conversation.now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    #[allow(dead_code)]
    pub fn insert_message(&self, message: NewMessage<'_>) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO messages( \
                   id,conversation_id,user_id,turn_id,seq,role,content,created_at,updated_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8) \
                 ON CONFLICT DO NOTHING",
                params![
                    message.id,
                    message.conversation_id,
                    message.user_id,
                    message.turn_id,
                    message.seq,
                    message.role,
                    message.content,
                    message.now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn insert_tool_call(&self, call: NewToolCall<'_>) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO tool_calls( \
                   id,conversation_id,message_id,user_id,tool_call_id,name,args_json,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) \
                 ON CONFLICT DO NOTHING",
                params![
                    call.id,
                    call.conversation_id,
                    call.message_id,
                    call.user_id,
                    call.tool_call_id,
                    call.name,
                    call.args_json,
                    call.now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn insert_tool_result(&self, result: NewToolResult<'_>) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO tool_results( \
                   id,tool_call_id,conversation_id,user_id,ok,summary,raw_json,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) \
                 ON CONFLICT DO NOTHING",
                params![
                    result.id,
                    result.tool_call_id,
                    result.conversation_id,
                    result.user_id,
                    result.ok,
                    result.summary,
                    result.raw_json,
                    result.now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn insert_event(&self, event: NewEvent<'_>) -> Result<(), String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "INSERT INTO events( \
                   id,conversation_id,user_id,turn_id,seq,type,payload_json,created_at \
                 ) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) \
                 ON CONFLICT DO NOTHING",
                params![
                    event.id,
                    event.conversation_id,
                    event.user_id,
                    event.turn_id,
                    event.seq,
                    event.event_type,
                    event.payload_json,
                    event.now
                ],
            )
            .map_err(db_error)?;
        Ok(())
    }

    pub fn repository(
        &self,
        user_id: &str,
        repository_id: &str,
    ) -> Result<Option<Repository>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![repository_id, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn repository_by_path(
        &self,
        user_id: &str,
        path: &str,
    ) -> Result<Option<Repository>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE path=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![path, user_id],
                repository_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn thread(&self, user_id: &str, thread_id: &str) -> Result<Option<Thread>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at \
                 FROM threads WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL AND state='active'",
                params![thread_id, user_id],
                thread_from_row,
            )
            .optional()
            .map_err(db_error)
    }

    pub fn mark_thread_archiving(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE threads SET state='archiving',updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL AND state='active'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown active thread".into());
        }
        Ok(())
    }

    pub fn restore_thread_active(&self, user_id: &str, thread_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE threads SET state='active',updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL AND state='archiving'",
                params![now, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    pub fn finish_thread_archive(
        &self,
        user_id: &str,
        thread_id: &str,
        archive_commit: &str,
        archived_at: i64,
    ) -> Result<(), String> {
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(
                "UPDATE threads SET state='archived',archive_commit=?1,archived_at=?2,updated_at=?2 WHERE id=?3 AND user_id=?4 AND deleted_at IS NULL AND state='archiving'",
                params![archive_commit, archived_at, thread_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown archiving thread".into());
        }
        Ok(())
    }

    pub fn registered_roots(&self, user_id: &str) -> Result<Vec<String>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT path FROM repositories WHERE user_id=?1 AND deleted_at IS NULL \
                 UNION \
                 SELECT worktree_path FROM threads WHERE user_id=?1 AND deleted_at IS NULL AND state='active'",
            )
            .map_err(db_error)?;
        let roots = statement
            .query_map([user_id], |row| row.get(0))
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(roots)
    }

    pub fn load_workspace(&self, user_id: &str) -> Result<WorkspaceStore, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut repositories_statement = connection
            .prepare(
                "SELECT id,name,path,base_branch,origin,remote_url,color,avatar_url,created_at,updated_at \
                 FROM repositories WHERE user_id=?1 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let repositories = repositories_statement
            .query_map([user_id], repository_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        let mut threads_statement = connection
            .prepare(
                "SELECT id,repository_id,title,branch,worktree_path,last_active,pinned,created_at,updated_at,state,archive_commit,archived_at \
                 FROM threads WHERE user_id=?1 AND deleted_at IS NULL AND state='active' ORDER BY last_active DESC",
            )
            .map_err(db_error)?;
        let threads = threads_statement
            .query_map([user_id], thread_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;

        Ok(WorkspaceStore {
            version: 2,
            repositories,
            threads,
        })
    }

    pub fn list_conversations(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Result<Vec<Conversation>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let mut statement = connection
            .prepare(
                "SELECT id,thread_id,title,created_at,updated_at FROM conversations \
                 WHERE user_id=?1 AND thread_id=?2 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(db_error)?;
        let conversations = statement
            .query_map(params![user_id, thread_id], conversation_from_row)
            .map_err(db_error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(db_error)?;
        Ok(conversations)
    }

    pub fn load_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<Option<ConversationHistory>, String> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let conversation = connection
            .query_row(
                "SELECT id,thread_id,title,created_at,updated_at FROM conversations \
                 WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
                params![conversation_id, user_id],
                conversation_from_row,
            )
            .optional()
            .map_err(db_error)?;
        let Some(conversation) = conversation else {
            return Ok(None);
        };

        let messages = collect_rows(&connection, "SELECT id,turn_id,seq,role,content,created_at FROM messages WHERE conversation_id=?1 AND user_id=?2 AND deleted_at IS NULL ORDER BY seq", params![conversation_id, user_id], message_from_row)?;
        let tool_calls = collect_rows(&connection, "SELECT id,message_id,tool_call_id,name,args_json,created_at FROM tool_calls WHERE conversation_id=?1 AND user_id=?2 ORDER BY created_at,id", params![conversation_id, user_id], tool_call_from_row)?;
        let tool_results = collect_rows(&connection, "SELECT id,tool_call_id,ok,summary,raw_json,created_at FROM tool_results WHERE conversation_id=?1 AND user_id=?2 ORDER BY created_at,id", params![conversation_id, user_id], tool_result_from_row)?;
        let events = collect_rows(&connection, "SELECT id,turn_id,seq,type,payload_json,created_at FROM events WHERE conversation_id=?1 AND user_id=?2 ORDER BY seq", params![conversation_id, user_id], event_from_row)?;

        Ok(Some(ConversationHistory {
            conversation,
            messages,
            tool_calls,
            tool_results,
            events,
        }))
    }

    pub fn soft_delete_conversation(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<(), String> {
        self.soft_delete("conversations", user_id, conversation_id)
    }

    /// Soft-delete a repository and every workspace/conversation it owns in one
    /// transaction so a deleted repository cannot reappear through stale threads.
    pub fn soft_delete_repository(&self, user_id: &str, repository_id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let mut connection = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?;
        let transaction = connection.transaction().map_err(db_error)?;
        let changed = transaction
            .execute(
                "UPDATE repositories SET deleted_at=?1,updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        if changed == 0 {
            return Err("unknown repositories".into());
        }
        transaction
            .execute(
                "UPDATE threads SET deleted_at=?1,updated_at=?1 WHERE repository_id=?2 AND user_id=?3 AND deleted_at IS NULL",
                params![now, repository_id, user_id],
            )
            .map_err(db_error)?;
        transaction
            .execute(
                "UPDATE conversations SET deleted_at=?1,updated_at=?1 WHERE user_id=?2 AND deleted_at IS NULL AND thread_id IN (SELECT id FROM threads WHERE repository_id=?3 AND user_id=?2)",
                params![now, user_id, repository_id],
            )
            .map_err(db_error)?;
        transaction.commit().map_err(db_error)
    }

    fn soft_delete(&self, table: &str, user_id: &str, id: &str) -> Result<(), String> {
        let now = chrono::Utc::now().timestamp();
        let sql = format!(
            "UPDATE {table} SET deleted_at=?1,updated_at=?1 WHERE id=?2 AND user_id=?3 AND deleted_at IS NULL"
        );
        let changed = self
            .connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .execute(&sql, params![now, id, user_id])
            .map_err(db_error)?;
        if changed == 0 {
            return Err(format!("unknown {table}"));
        }
        Ok(())
    }

    #[cfg(test)]
    fn message_content(&self, id: &str) -> Result<Option<String>, String> {
        self.connection
            .lock()
            .map_err(|_| "workspace store lock poisoned".to_string())?
            .query_row("SELECT content FROM messages WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(db_error)
    }
}

fn collect_rows<T, P, F>(
    connection: &Connection,
    sql: &str,
    params: P,
    mapper: F,
) -> Result<Vec<T>, String>
where
    P: Params,
    F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
{
    let mut statement = connection.prepare(sql).map_err(db_error)?;
    let rows = statement
        .query_map(params, mapper)
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(rows)
}

fn conversation_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Conversation> {
    Ok(Conversation {
        id: row.get(0)?,
        thread_id: row.get(1)?,
        title: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

fn message_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    Ok(Message {
        id: row.get(0)?,
        turn_id: row.get(1)?,
        seq: row.get(2)?,
        role: row.get(3)?,
        content: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn tool_call_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ToolCall> {
    Ok(ToolCall {
        id: row.get(0)?,
        message_id: row.get(1)?,
        tool_call_id: row.get(2)?,
        name: row.get(3)?,
        args_json: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn tool_result_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ToolResult> {
    Ok(ToolResult {
        id: row.get(0)?,
        tool_call_id: row.get(1)?,
        ok: row.get(2)?,
        summary: row.get(3)?,
        raw_json: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn event_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<StoredEvent> {
    Ok(StoredEvent {
        id: row.get(0)?,
        turn_id: row.get(1)?,
        seq: row.get(2)?,
        event_type: row.get(3)?,
        payload_json: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn repository_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Repository> {
    Ok(Repository {
        id: row.get(0)?,
        name: row.get(1)?,
        path: row.get(2)?,
        base_branch: row.get(3)?,
        origin: row.get(4)?,
        remote_url: row.get(5)?,
        color: row.get(6)?,
        avatar_url: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn thread_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Thread> {
    Ok(Thread {
        id: row.get(0)?,
        repository_id: row.get(1)?,
        title: row.get(2)?,
        branch: row.get(3)?,
        worktree_path: row.get(4)?,
        last_active: row.get(5)?,
        pinned: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        state: row.get(9)?,
        archive_commit: row.get(10)?,
        archived_at: row.get(11)?,
    })
}

fn db_error(error: rusqlite::Error) -> String {
    format!("workspace database error: {error}")
}

async fn run_store_command<T, F>(work: F) -> Result<T, crate::reliability::ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let task = tauri::async_runtime::spawn_blocking(work);
    tokio::time::timeout(std::time::Duration::from_secs(10), task)
        .await
        .map_err(|_| {
            crate::reliability::ServiceError::new(
                "timed_out",
                "The local repository database did not respond in time.",
                true,
            )
        })?
        .map_err(|_| crate::reliability::ServiceError::internal())?
        .map_err(|_| {
            crate::reliability::ServiceError::new(
                "unavailable",
                "The local repository database is unavailable.",
                true,
            )
        })
}

#[tauri::command]
pub async fn load_workspace(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
) -> Result<WorkspaceStore, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to load repositories.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.load_workspace(&user_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn list_conversations(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    thread_id: String,
) -> Result<Vec<Conversation>, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to load conversations.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.list_conversations(&user_id, &thread_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn load_conversation(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<Option<ConversationHistory>, crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to load conversations.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.load_conversation(&user_id, &conversation_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_repository(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    repository_id: String,
) -> Result<(), crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to manage repositories.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.soft_delete_repository(&user_id, &repository_id)).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn delete_conversation(
    store: tauri::State<'_, std::sync::Arc<Store>>,
    auth: tauri::State<'_, std::sync::Arc<crate::auth::AuthService>>,
    conversation_id: String,
) -> Result<(), crate::reliability::ServiceError> {
    let user_id = current_user_id(&auth).map_err(|_| {
        crate::reliability::ServiceError::new(
            "authentication_required",
            "Sign in to manage conversations.",
            false,
        )
    })?;
    let store = store.inner().clone();
    run_store_command(move || store.soft_delete_conversation(&user_id, &conversation_id)).await
}

fn current_user_id(auth: &crate::auth::AuthService) -> Result<String, String> {
    auth.current_user_id()
        .ok_or_else(|| "signed_out".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::PublicUser;

    fn user() -> PublicUser {
        PublicUser {
            id: "user-1".into(),
            email: "dev@example.com".into(),
            email_verified: true,
            display_name: "Dev".into(),
            given_name: "D".into(),
            family_name: "Ev".into(),
            avatar_url: String::new(),
            locale: "en".into(),
        }
    }

    #[test]
    fn migrates_and_round_trips_workspace_and_conversation_rows() {
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();
        let repository = Repository {
            id: "repository-1".into(),
            name: "exec".into(),
            path: "/tmp/exec".into(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: Some("orange".into()),
            avatar_url: None,
            created_at: 10,
            updated_at: 10,
        };
        let thread = Thread {
            id: "thread-1".into(),
            repository_id: repository.id.clone(),
            title: "First thread".into(),
            branch: "exec/thread/thread-1".into(),
            worktree_path: "/tmp/.exec-threads/exec/thread-1".into(),
            last_active: 11,
            pinned: false,
            created_at: 11,
            updated_at: 11,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        store.insert_repository("user-1", &repository).unwrap();
        store.insert_thread("user-1", &thread).unwrap();
        store
            .insert_conversation(NewConversation {
                id: "conversation-1",
                thread_id: &thread.id,
                user_id: "user-1",
                title: "Untitled",
                now: 12,
            })
            .unwrap();
        for _ in 0..2 {
            store
                .insert_message(NewMessage {
                    id: "message-1",
                    conversation_id: "conversation-1",
                    user_id: "user-1",
                    turn_id: Some(1),
                    seq: 1,
                    role: "user",
                    content: "hello",
                    now: 13,
                })
                .unwrap();
        }
        store
            .insert_tool_call(NewToolCall {
                id: "call-row-1",
                conversation_id: "conversation-1",
                message_id: Some("message-1"),
                user_id: "user-1",
                tool_call_id: Some("call-1"),
                name: "read",
                args_json: Some(r#"{"path":"README.md"}"#),
                now: 14,
            })
            .unwrap();
        store
            .insert_tool_result(NewToolResult {
                id: "result-1",
                tool_call_id: "call-1",
                conversation_id: "conversation-1",
                user_id: "user-1",
                ok: true,
                summary: Some("read README.md"),
                raw_json: Some(r#"{"bytes":42}"#),
                now: 15,
            })
            .unwrap();
        for _ in 0..2 {
            store
                .insert_event(NewEvent {
                    id: "event-1",
                    conversation_id: "conversation-1",
                    user_id: "user-1",
                    turn_id: Some(1),
                    seq: 1,
                    event_type: "tool_result",
                    payload_json: Some(r#"{"ok":true}"#),
                    now: 16,
                })
                .unwrap();
        }

        let workspace = store.load_workspace("user-1").unwrap();
        assert_eq!(workspace.repositories, vec![repository]);
        assert_eq!(workspace.threads, vec![thread]);
        assert_eq!(
            store.message_content("message-1").unwrap().as_deref(),
            Some("hello")
        );
        assert_eq!(
            store
                .list_conversations("user-1", "thread-1")
                .unwrap()
                .len(),
            1
        );
        let history = store
            .load_conversation("user-1", "conversation-1")
            .unwrap()
            .unwrap();
        assert_eq!(history.messages.len(), 1);
        assert_eq!(history.messages[0].content, "hello");
        assert_eq!(history.tool_calls[0].name, "read");
        assert!(history.tool_results[0].ok);
        assert_eq!(history.events.len(), 1);
        assert_eq!(history.events[0].event_type, "tool_result");
        assert!(store
            .load_conversation("user-2", "conversation-1")
            .unwrap()
            .is_none());
    }

    #[test]
    fn archived_threads_leave_history_but_not_active_workspace_roots() {
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();
        let repository = Repository {
            id: "repository-archive".into(),
            name: "exec".into(),
            path: "/tmp/exec".into(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: None,
            avatar_url: None,
            created_at: 10,
            updated_at: 10,
        };
        let thread = Thread {
            id: "wt-11111".into(),
            repository_id: repository.id.clone(),
            title: "Archive me".into(),
            branch: "vox/thread/wt-11111".into(),
            worktree_path: "/tmp/exec/worktrees/exec/wt-11111".into(),
            last_active: 11,
            pinned: false,
            created_at: 11,
            updated_at: 11,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        store.insert_repository("user-1", &repository).unwrap();
        store.insert_thread("user-1", &thread).unwrap();
        store
            .insert_conversation(NewConversation {
                id: "archive-conversation",
                thread_id: &thread.id,
                user_id: "user-1",
                title: "Archive chat",
                now: 12,
            })
            .unwrap();

        store.mark_thread_archiving("user-1", &thread.id).unwrap();
        store
            .finish_thread_archive("user-1", &thread.id, "abc123", 13)
            .unwrap();

        assert!(store.load_workspace("user-1").unwrap().threads.is_empty());
        assert_eq!(store.thread("user-1", &thread.id).unwrap(), None);
        assert_eq!(
            store
                .registered_roots("user-1")
                .unwrap()
                .into_iter()
                .filter(|root| root == &thread.worktree_path)
                .count(),
            0
        );
        assert_eq!(
            store
                .list_conversations("user-1", &thread.id)
                .unwrap()
                .len(),
            1
        );

        let connection = store.connection.lock().unwrap();
        let persisted: (String, Option<String>, Option<i64>) = connection
            .query_row(
                "SELECT state,archive_commit,archived_at FROM threads WHERE id=?1",
                [&thread.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(
            persisted,
            ("archived".into(), Some("abc123".into()), Some(13))
        );
    }

    #[test]
    fn conversation_worktree_lookup_accepts_equivalent_paths() {
        let store = Store::open_in_memory().unwrap();
        store.upsert_user(&user()).unwrap();
        let root = std::env::temp_dir().join(format!("exec-store-{}", uuid::Uuid::new_v4()));
        let repository_path = root.join("repository");
        let worktree_path = root.join("worktree");
        std::fs::create_dir_all(worktree_path.join("nested")).unwrap();
        std::fs::create_dir_all(&repository_path).unwrap();
        let repository = Repository {
            id: "canonical-repository".into(),
            name: "repository".into(),
            path: repository_path.to_string_lossy().into_owned(),
            base_branch: "main".into(),
            origin: "local".into(),
            remote_url: None,
            color: None,
            avatar_url: None,
            created_at: 1,
            updated_at: 1,
        };
        let thread = Thread {
            id: "canonical-thread".into(),
            repository_id: repository.id.clone(),
            title: "Thread".into(),
            branch: "exec/thread/canonical".into(),
            worktree_path: worktree_path.to_string_lossy().into_owned(),
            last_active: 1,
            pinned: false,
            created_at: 1,
            updated_at: 1,
            state: "active".into(),
            archive_commit: None,
            archived_at: None,
        };
        store.insert_repository("user-1", &repository).unwrap();
        store.insert_thread("user-1", &thread).unwrap();

        let equivalent = worktree_path.join("nested").join("..");
        store
            .ensure_conversation(
                "user-1",
                "canonical-conversation",
                &equivalent.to_string_lossy(),
                "Untitled",
            )
            .unwrap();
        assert_eq!(
            store
                .list_conversations("user-1", &thread.id)
                .unwrap()
                .len(),
            1
        );

        let mut second_user = user();
        second_user.id = "user-2".into();
        second_user.email = "other@example.com".into();
        store.upsert_user(&second_user).unwrap();
        let mut second_repository = repository.clone();
        second_repository.id = "canonical-repository-2".into();
        store
            .insert_repository("user-2", &second_repository)
            .unwrap();
        let mut second_thread = thread.clone();
        second_thread.id = "canonical-thread-2".into();
        second_thread.repository_id = second_repository.id;
        store.insert_thread("user-2", &second_thread).unwrap();
        assert_eq!(
            store
                .ensure_conversation(
                    "user-2",
                    "canonical-conversation",
                    &worktree_path.to_string_lossy(),
                    "Untitled",
                )
                .unwrap_err(),
            "conversation id belongs to another workspace"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn upgrades_an_existing_project_database_to_repositories_without_losing_rows() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);",
            )
            .unwrap();
        connection.execute_batch(MIGRATION_V1).unwrap();
        connection
            .execute(
                "INSERT INTO schema_migrations(version, applied_at) VALUES(1, 1)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-1','dev@example.com',1,1)",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO projects(id,user_id,name,origin,created_at,updated_at,path,base_branch) VALUES('repository-1','user-1','exec','local',1,1,'/tmp/exec','main')",
                [],
            )
            .unwrap();
        connection
            .execute(
                "INSERT INTO threads(id,project_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('thread-1','repository-1','user-1','Thread',1,1,1,'thread-1','/tmp/thread-1')",
                [],
            )
            .unwrap();

        let store = Store::from_connection(connection).unwrap();
        let connection = store.connection.lock().unwrap();
        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM schema_migrations", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(version, 4);
        let persisted: (String, String) = connection
            .query_row(
                "SELECT r.name,t.repository_id FROM repositories r JOIN threads t ON t.repository_id=r.id",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(persisted, ("exec".into(), "repository-1".into()));
        let foreign_key_errors: i64 = connection
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(foreign_key_errors, 0);
    }

    #[test]
    fn scopes_workspace_rows_by_user() {
        let store = Store::open_in_memory().unwrap();
        let mut second = user();
        second.id = "user-2".into();
        second.email = "other@example.com".into();
        store.upsert_user(&user()).unwrap();
        store.upsert_user(&second).unwrap();
        assert!(store
            .load_workspace("user-2")
            .unwrap()
            .repositories
            .is_empty());
    }
}
