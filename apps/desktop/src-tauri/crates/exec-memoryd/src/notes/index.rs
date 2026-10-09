use super::{Catalog, Lane};
use exec_memory_protocol::MemoryStatus;
pub(crate) fn generated(lane: &Lane, catalog: &Catalog) -> Vec<u8> {
    let mut entries = catalog.entries.iter().collect::<Vec<_>>();
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    let mut text = format!(
        "---\nexec-memory: 2\nkind: index\nscope: {}\n---\n# {} memory\n\n## Index\n",
        lane.scope().as_str(),
        if lane.scope() == super::NoteScope::Personal {
            "Personal"
        } else {
            "Project"
        }
    );
    for entry in entries
        .iter()
        .filter(|e| e.note.status == MemoryStatus::Active)
    {
        let note = &entry.note;
        let stem = entry
            .path
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or("");
        text.push_str(&format!(
            "- [[{stem}]] {} [labels: {}; applies_when: {}; r{}; updated: {}]\n",
            note.title,
            note.labels.join(" "),
            note.applies_when.as_deref().unwrap_or(""),
            note.revision,
            &note.updated[..10]
        ));
    }
    text.push_str("\n## Archived - skip\n");
    for entry in entries
        .iter()
        .filter(|e| e.note.status != MemoryStatus::Active)
    {
        let stem = entry
            .path
            .file_stem()
            .and_then(|v| v.to_str())
            .unwrap_or("");
        text.push_str(&format!(
            "- [[{stem}]] {} [status: {}]\n",
            entry.note.title,
            if entry.note.status == MemoryStatus::Archived {
                "archived"
            } else {
                "superseded"
            }
        ));
    }
    text.into_bytes()
}
