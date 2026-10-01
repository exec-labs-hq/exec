use exec_memory_protocol::{MemoryDraft, MemoryScopeKind, RawDraft};

#[test]
fn project_drafts_require_a_nonempty_project_id() {
    for scope_id in [None, Some("   ".to_string())] {
        let result = MemoryDraft::tidy(RawDraft {
            title: "Run checks".into(),
            lines: vec!["Run the lockfile check.".into()],
            labels: vec![],
            applies_when: None,
            refs: vec![],
            scope_kind: MemoryScopeKind::Project,
            scope_id,
        });
        assert!(result.unwrap_err().contains("project"));
    }
}

#[test]
fn global_drafts_discard_any_stale_project_id() {
    let draft = MemoryDraft::tidy(RawDraft {
        title: "Run checks".into(),
        lines: vec!["Run the lockfile check.".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: Some("proj_old".into()),
    })
    .unwrap();
    assert_eq!(draft.scope_id, None);
}

#[test]
fn project_drafts_normalize_surrounding_scope_whitespace() {
    let draft = MemoryDraft::tidy(RawDraft {
        title: "Run checks".into(),
        lines: vec!["Run the lockfile check.".into()],
        labels: vec![],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("  proj_known  ".into()),
    })
    .unwrap();
    assert_eq!(draft.scope_id.as_deref(), Some("proj_known"));
}
