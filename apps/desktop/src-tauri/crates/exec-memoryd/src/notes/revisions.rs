use super::{
    model::{parse_actor, timestamp},
    Note, NoteError, Result, Revision,
};
use exec_memory_protocol::{EventAction, MemoryEvent, Via};

fn split(text: &str) -> Result<Vec<String>> {
    let mut result = vec![];
    let mut value = String::new();
    let mut escape = false;
    for c in text.chars() {
        if escape {
            value.push(c);
            escape = false;
        } else if c == '\\' {
            escape = true;
        } else if c == '|' {
            result.push(value.trim().to_string());
            value.clear();
        } else {
            value.push(c);
        }
    }
    if escape {
        return Err(NoteError::Invalid("bad revision escape".into()));
    }
    result.push(value.trim().to_string());
    Ok(result)
}
pub(crate) fn parse_revision(line: &str) -> Result<Revision> {
    let fields = split(
        line.strip_prefix("- r")
            .ok_or_else(|| NoteError::Invalid("bad revision log".into()))?,
    )?;
    if !(5..=6).contains(&fields.len()) {
        return Err(NoteError::Invalid("bad revision fields".into()));
    }
    let revision = fields[0]
        .parse::<u32>()
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| NoteError::Invalid("bad revision number".into()))?;
    super::format::valid_time(&fields[1])?;
    super::format::valid_actor(&fields[2])?;
    if !["ui", "mcp", "curation", "import"].contains(&fields[3].as_str())
        || ![
            "created",
            "appended",
            "replaced",
            "edited",
            "archived",
            "restored",
            "superseded",
        ]
        .contains(&fields[4].as_str())
    {
        return Err(NoteError::Invalid("bad revision action".into()));
    }
    let note = fields.get(5).cloned();
    if note.as_ref().is_some_and(|s| s.chars().count() > 120) {
        return Err(NoteError::Invalid("revision detail too long".into()));
    }
    Ok(Revision {
        revision,
        time: fields[1].clone(),
        actor: fields[2].clone(),
        via: fields[3].clone(),
        action: fields[4].clone(),
        note,
    })
}
fn escaped(text: &str) -> String {
    text.replace('\\', "\\\\").replace('|', "\\|")
}
pub(crate) fn render_revision(rev: &Revision) -> String {
    let mut text = format!(
        "- r{} | {} | {} | {} | {}",
        rev.revision,
        rev.time,
        escaped(&rev.actor),
        rev.via,
        rev.action
    );
    if let Some(note) = &rev.note {
        text.push_str(" | ");
        text.push_str(&escaped(note));
    }
    text
}
impl Note {
    pub fn events(&self) -> Vec<MemoryEvent> {
        self.revisions
            .iter()
            .map(|rev| MemoryEvent {
                id: format!("{}:r{}", self.id, rev.revision),
                action: match rev.action.as_str() {
                    "appended" => EventAction::Extended,
                    "edited" => EventAction::Edited,
                    "replaced" | "superseded" => EventAction::Replaced,
                    "archived" => EventAction::Archived,
                    "restored" => EventAction::Restored,
                    _ => EventAction::Created,
                },
                actor: parse_actor(&rev.actor),
                via: match rev.via.as_str() {
                    "ui" => Via::Ui,
                    "mcp" => Via::Mcp,
                    _ => Via::ScanReview,
                },
                detail: rev
                    .note
                    .as_ref()
                    .map(|note| serde_json::json!({"note": note})),
                created_at: timestamp(&rev.time),
            })
            .collect()
    }
}
