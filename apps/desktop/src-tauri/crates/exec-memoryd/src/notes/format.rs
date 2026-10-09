use super::{
    revisions::{parse_revision, render_revision},
    validation::{invalid, limited},
    Note, NoteScope, Result,
};
use exec_memory_protocol::MemoryStatus;
use std::collections::BTreeMap;

pub(crate) use super::validation::{valid_actor, valid_id, valid_time};

pub const MAX_NOTE_BYTES: usize = 65_536;
const KNOWN: &[&str] = &[
    "exec-memory",
    "id",
    "scope",
    "title",
    "status",
    "labels",
    "applies_when",
    "ref",
    "revision",
    "created",
    "created_by",
    "updated",
    "updated_by",
    "archived_at",
    "superseded_by",
];
pub fn parse(bytes: &[u8], filename: &str, scope: NoteScope) -> Result<Note> {
    if bytes.len() > MAX_NOTE_BYTES {
        return Err(invalid("note too large"));
    }
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("note is not UTF-8"))?;
    if text.lines().any(|line| {
        line.starts_with("<<<<<<<") || line.starts_with("=======") || line.starts_with(">>>>>>>")
    }) {
        return Err(invalid("unresolved merge conflict"));
    }
    let text = text
        .strip_prefix("---\n")
        .ok_or_else(|| invalid("missing header"))?;
    let (head, rest) = text
        .split_once("\n---\n")
        .ok_or_else(|| invalid("unclosed header"))?;
    let mut fields = BTreeMap::new();
    let mut refs = vec![];
    let mut unknown_fields = vec![];
    for line in head.lines() {
        let (key, value) = line
            .split_once(':')
            .ok_or_else(|| invalid("bad header field"))?;
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
        {
            return Err(invalid("bad header key"));
        }
        let value = value.strip_prefix(' ').unwrap_or(value).to_string();
        if key == "ref" {
            limited(&value, 300)?;
            refs.push(value);
            continue;
        }
        if fields.insert(key.to_string(), value.clone()).is_some() {
            return Err(invalid("duplicate header key"));
        }
        if !KNOWN.contains(&key) {
            unknown_fields.push((key.to_string(), value));
        }
    }
    let required = |key: &str| {
        fields
            .get(key)
            .cloned()
            .ok_or_else(|| invalid("missing header field"))
    };
    if required("exec-memory")? != "2" {
        return Err(invalid("unsupported format version"));
    }
    let id = required("id")?;
    valid_id(&id)?;
    if !filename.ends_with(&format!("-{}.md", &id[4..12]))
        || filename.contains('/')
        || filename.contains('\\')
    {
        return Err(invalid("filename does not match memory id"));
    }
    if required("scope")? != scope.as_str() {
        return Err(invalid("wrong lane"));
    }
    let title = required("title")?;
    limited(&title, 80)?;
    if title.trim().is_empty() {
        return Err(invalid("empty title"));
    }
    let status = match required("status")?.as_str() {
        "active" => MemoryStatus::Active,
        "archived" => MemoryStatus::Archived,
        "superseded" => MemoryStatus::Superseded,
        _ => return Err(invalid("bad status")),
    };
    let labels = fields
        .get("labels")
        .map(|v| v.split_whitespace().map(str::to_string).collect::<Vec<_>>())
        .unwrap_or_default();
    if labels.len() > 4
        || refs.len() > 8
        || labels.iter().any(|label| {
            label.len() > 32
                || label.is_empty()
                || !label
                    .chars()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        })
    {
        return Err(invalid("bad labels or references"));
    }
    let optional = |key: &str| fields.get(key).filter(|s| !s.is_empty()).cloned();
    let applies_when = optional("applies_when");
    if let Some(value) = &applies_when {
        limited(value, 200)?;
    }
    let revision = required("revision")?
        .parse::<u32>()
        .ok()
        .filter(|r| *r > 0)
        .ok_or_else(|| invalid("bad revision"))?;
    let created = required("created")?;
    valid_time(&created)?;
    let updated = required("updated")?;
    valid_time(&updated)?;
    let created_by = required("created_by")?;
    valid_actor(&created_by)?;
    let updated_by = required("updated_by")?;
    valid_actor(&updated_by)?;
    let archived_at = optional("archived_at");
    if let Some(value) = &archived_at {
        valid_time(value)?;
    }
    let superseded_by = optional("superseded_by");
    if let Some(value) = &superseded_by {
        valid_id(value)?;
    }
    if status == MemoryStatus::Archived && archived_at.is_none() {
        return Err(invalid("missing archive timestamp"));
    }
    if (status == MemoryStatus::Superseded) != superseded_by.is_some() {
        return Err(invalid("bad supersession target"));
    }
    let mut fence: Option<(char, usize)> = None;
    let mut offset = 0;
    let mut log_start = None;
    for line in rest.split_inclusive('\n') {
        let plain = line.trim_end_matches('\n');
        let trimmed = plain.trim_start();
        let marker = trimmed.chars().next().filter(|c| *c == '`' || *c == '~');
        if let Some(mark) = marker {
            let count = trimmed.chars().take_while(|c| *c == mark).count();
            if count >= 3 {
                match fence {
                    None => fence = Some((mark, count)),
                    Some((open, length))
                        if open == mark
                            && count >= length
                            && trimmed[count..].trim().is_empty() =>
                    {
                        fence = None
                    }
                    _ => {}
                }
            }
        }
        if fence.is_none() && plain == "## Revisions" {
            log_start = Some(offset);
            break;
        }
        offset += line.len();
    }
    let start = log_start.ok_or_else(|| invalid("missing revision log"))?;
    let body = rest[..start]
        .strip_suffix("\n\n")
        .unwrap_or(&rest[..start])
        .to_string();
    if body.lines().count() > 12
        || body.chars().count() > 2000
        || body.lines().any(|l| l.chars().count() > 240)
    {
        return Err(invalid("body limit exceeded"));
    }
    let mut revisions = vec![];
    for line in rest[start..].lines().skip(1).filter(|l| !l.is_empty()) {
        revisions.push(parse_revision(line)?);
    }
    if revisions.is_empty()
        || revisions.len() > 50
        || revisions.iter().any(|r| r.revision > revision)
        || revisions
            .windows(2)
            .any(|pair| pair[0].revision <= pair[1].revision)
    {
        return Err(invalid("bad revision log bound"));
    }
    Ok(Note {
        id,
        scope,
        title,
        status,
        labels,
        applies_when,
        refs,
        revision,
        created,
        created_by,
        updated,
        updated_by,
        archived_at,
        superseded_by,
        body,
        revisions,
        unknown_fields,
    })
}
pub fn render(note: &Note) -> Result<Vec<u8>> {
    valid_id(&note.id)?;
    let status = match note.status {
        MemoryStatus::Active => "active",
        MemoryStatus::Archived => "archived",
        MemoryStatus::Superseded => "superseded",
    };
    let mut text = format!("---\nexec-memory: 2\nid: {}\nscope: {}\ntitle: {}\nstatus: {}\nlabels: {}\napplies_when: {}\n", note.id, note.scope.as_str(), note.title, status, note.labels.join(" "), note.applies_when.as_deref().unwrap_or(""));
    for reference in &note.refs {
        text.push_str(&format!("ref: {reference}\n"));
    }
    text.push_str(&format!("revision: {}\ncreated: {}\ncreated_by: {}\nupdated: {}\nupdated_by: {}\narchived_at: {}\nsuperseded_by: {}\n", note.revision, note.created, note.created_by, note.updated, note.updated_by, note.archived_at.as_deref().unwrap_or(""), note.superseded_by.as_deref().unwrap_or("")));
    for (key, value) in &note.unknown_fields {
        text.push_str(&format!("{key}: {value}\n"));
    }
    text.push_str("---\n");
    text.push_str(&note.body);
    text.push_str("\n\n## Revisions\n");
    for revision in &note.revisions {
        text.push_str(&render_revision(revision));
        text.push('\n');
    }
    parse(text.as_bytes(), &note.filename(), note.scope)?;
    Ok(text.into_bytes())
}
