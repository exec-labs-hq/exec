use super::*;
use exec_memory_protocol::MemoryStatus;
pub(super) fn fixture() -> Note {
    Note {
        id: "mem_ea2db427-d086-4870-abc6-725251e8a263".into(),
        scope: NoteScope::Project,
        title: "Build scripts".into(),
        status: MemoryStatus::Active,
        labels: vec!["build".into()],
        applies_when: None,
        refs: vec![],
        revision: 1,
        created: "2026-10-08T10:00:00Z".into(),
        created_by: "agent:codex".into(),
        updated: "2026-10-08T10:00:00Z".into(),
        updated_by: "agent:codex".into(),
        archived_at: None,
        superseded_by: None,
        body: "Run pnpm for script edits".into(),
        revisions: vec![Revision {
            revision: 1,
            time: "2026-10-08T10:00:00Z".into(),
            actor: "agent:codex".into(),
            via: "mcp".into(),
            action: "created".into(),
            note: None,
        }],
        unknown_fields: vec![],
    }
}
#[test]
fn roundtrip_preserves_unknown_fields_fences_and_escaped_revision_detail() {
    let mut note = fixture();
    note.body = "```rust\n  ## Revisions\nstatus: archived\n\tlet answer = 42;\n```".into();
    note.unknown_fields = vec![("custom-key".into(), "  value: untouched".into())];
    note.revisions[0].note = Some("rule | reason \\ path".into());
    let bytes = render(&note).unwrap();
    assert_eq!(parse(&bytes, &note.filename(), note.scope).unwrap(), note);
}
#[test]
fn parser_rejects_bad_headers_conflicts_and_bounds() {
    let note = fixture();
    let text = String::from_utf8(render(&note).unwrap()).unwrap();
    for bad in [
        text.replace("status: active", "status: active\nstatus: archived"),
        text.replace("exec-memory: 2", "exec-memory: 3"),
        text.replace("revision: 1", "revision: 0"),
        text.replace("Run pnpm", "<<<<<<< branch\nRun pnpm"),
        text.replace("scope: project", "scope: personal"),
    ] {
        assert!(parse(bad.as_bytes(), &note.filename(), note.scope).is_err());
    }
    assert!(parse(&vec![b' '; 65_537], &note.filename(), note.scope).is_err());
    assert!(parse(text.as_bytes(), "wrong-id.md", note.scope).is_err());
}
#[test]
fn header_order_is_irrelevant_and_body_status_is_data() {
    let mut note = fixture();
    note.status = MemoryStatus::Archived;
    note.archived_at = Some(note.updated.clone());
    note.body = "```\nstatus: active\n## Revisions\n```".into();
    let text = String::from_utf8(render(&note).unwrap()).unwrap();
    let reordered = text.replace(
        "exec-memory: 2\nid: mem_ea2db427-d086-4870-abc6-725251e8a263",
        "id: mem_ea2db427-d086-4870-abc6-725251e8a263\nexec-memory: 2",
    );
    let parsed = parse(reordered.as_bytes(), &note.filename(), note.scope).unwrap();
    assert_eq!(parsed.status, MemoryStatus::Archived);
    assert_eq!(parsed.body, note.body);
}

#[test]
fn blank_lines_count_toward_body_bound_and_revisions_have_unique_descending_numbers() {
    let mut note = fixture();
    note.body = format!("fact{}", "\n".repeat(13));
    assert!(render(&note).is_err());
    note.body = "fact".into();
    note.revisions.push(note.revisions[0].clone());
    assert!(render(&note).is_err());
}
