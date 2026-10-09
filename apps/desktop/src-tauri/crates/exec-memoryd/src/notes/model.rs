use chrono::{DateTime, Utc};
use exec_memory_protocol::{Actor, ActorKind, MemoryRecord, MemoryScopeKind, MemoryStatus, Via};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoteScope {
    Personal,
    Project,
}
impl NoteScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Personal => "personal",
            Self::Project => "project",
        }
    }
    pub fn from_kind(kind: MemoryScopeKind) -> Self {
        match kind {
            MemoryScopeKind::Project => Self::Project,
            MemoryScopeKind::UserGlobal => Self::Personal,
        }
    }
    pub fn kind(self) -> MemoryScopeKind {
        match self {
            Self::Personal => MemoryScopeKind::UserGlobal,
            Self::Project => MemoryScopeKind::Project,
        }
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    pub revision: u32,
    pub time: String,
    pub actor: String,
    pub via: String,
    pub action: String,
    pub note: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub scope: NoteScope,
    pub title: String,
    pub status: MemoryStatus,
    pub labels: Vec<String>,
    pub applies_when: Option<String>,
    pub refs: Vec<String>,
    pub revision: u32,
    pub created: String,
    pub created_by: String,
    pub updated: String,
    pub updated_by: String,
    pub archived_at: Option<String>,
    pub superseded_by: Option<String>,
    /// Exact Markdown body, including fences and whitespace.
    pub body: String,
    pub revisions: Vec<Revision>,
    pub unknown_fields: Vec<(String, String)>,
}
impl Note {
    pub fn to_record(&self, scope_id: Option<String>) -> MemoryRecord {
        MemoryRecord {
            id: self.id.clone(),
            scope_kind: self.scope.kind(),
            scope_id: if self.scope == NoteScope::Project {
                scope_id
            } else {
                None
            },
            title: self.title.clone(),
            body: self.body.clone(),
            labels: self.labels.clone(),
            applies_when: self.applies_when.clone(),
            refs: self.refs.clone(),
            status: self.status,
            revision: self.revision,
            confirmed_count: 0,
            archived_at: self.archived_at.as_deref().map(timestamp),
            superseded_by: self.superseded_by.clone(),
            created_by: parse_actor(&self.created_by),
            helpful_count: 0,
            harmful_count: 0,
            created_at: timestamp(&self.created),
            updated_at: timestamp(&self.updated),
            last_used_at: None,
            path: None,
            read_ref: None,
        }
    }
    pub fn from_record(record: &MemoryRecord) -> Self {
        Self {
            id: record.id.clone(),
            scope: NoteScope::from_kind(record.scope_kind),
            title: record.title.clone(),
            status: record.status,
            labels: record.labels.clone(),
            applies_when: record.applies_when.clone(),
            refs: record.refs.clone(),
            revision: record.revision,
            created: time(record.created_at),
            created_by: actor_text(&record.created_by),
            updated: time(record.updated_at),
            updated_by: actor_text(&record.created_by),
            archived_at: record.archived_at.map(time),
            superseded_by: record.superseded_by.clone(),
            body: record.body.clone(),
            revisions: vec![],
            unknown_fields: vec![],
        }
    }
    pub fn filename(&self) -> String {
        let mut slug = String::new();
        let mut dash = false;
        for c in self.title.chars().flat_map(char::to_lowercase) {
            if c.is_ascii_alphanumeric() {
                if dash && !slug.is_empty() {
                    slug.push('-');
                }
                slug.push(c);
                dash = false;
            } else {
                dash = true;
            }
            if slug.len() >= 60 {
                break;
            }
        }
        let slug = slug.trim_end_matches('-');
        format!(
            "{}-{}.md",
            if slug.is_empty() { "memory" } else { slug },
            self.id
                .strip_prefix("mem_")
                .unwrap_or(&self.id)
                .chars()
                .take(8)
                .collect::<String>()
        )
    }
    pub fn add_revision(&mut self, actor: &Actor, via: Via, action: &str) {
        self.updated = now();
        self.updated_by = actor_text(actor);
        self.revisions.insert(
            0,
            Revision {
                revision: self.revision,
                time: self.updated.clone(),
                actor: self.updated_by.clone(),
                via: via_text(via).into(),
                action: action.into(),
                note: None,
            },
        );
        self.revisions.truncate(50);
    }
}
pub(crate) fn now() -> String {
    Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}
pub(crate) fn time(value: i64) -> String {
    DateTime::from_timestamp(value, 0)
        .unwrap_or(DateTime::<Utc>::UNIX_EPOCH)
        .format("%Y-%m-%dT%H:%M:%SZ")
        .to_string()
}
pub(crate) fn timestamp(value: &str) -> i64 {
    DateTime::parse_from_rfc3339(value)
        .map(|v| v.timestamp())
        .unwrap_or(0)
}
pub(crate) fn actor_text(actor: &Actor) -> String {
    match actor.kind {
        ActorKind::User => "user".into(),
        ActorKind::Agent => actor
            .harness_id
            .as_ref()
            .map(|id| format!("agent:{id}"))
            .unwrap_or("agent".into()),
    }
}
pub(crate) fn parse_actor(text: &str) -> Actor {
    if text == "user" {
        Actor::user()
    } else {
        Actor::agent(text.strip_prefix("agent:").map(str::to_string))
    }
}
pub(crate) fn via_text(via: Via) -> &'static str {
    match via {
        Via::Ui => "ui",
        Via::Mcp => "mcp",
        Via::ScanReview => "curation",
    }
}
