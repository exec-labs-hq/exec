//! A many-worktree Console union cannot grow the serialized FTS corpus unboundedly.
use super::*;
use exec_memory_protocol::{Actor, MemoryScopeKind, MemoryStatus};

#[test]
fn console_corpus_keeps_the_newest_four_thousand_across_all_lanes() {
    let template = MemoryRecord {
        path: None,
        read_ref: None,
        id: "seed".into(),
        scope_kind: MemoryScopeKind::Project,
        scope_id: Some("project".into()),
        title: "Rivet guidance".into(),
        body: "Use rivet".into(),
        labels: vec![],
        applies_when: None,
        refs: vec![],
        status: MemoryStatus::Active,
        revision: 1,
        confirmed_count: 0,
        archived_at: None,
        superseded_by: None,
        created_by: Actor::user(),
        helpful_count: 0,
        harmful_count: 0,
        created_at: 0,
        updated_at: 0,
        last_used_at: None,
    };
    let records = (0..6000)
        .map(|index| {
            let mut memory = template.clone();
            memory.id = format!("memory-{index}");
            memory.path = Some(format!("/checkout-{}/memory-{index}.md", index % 3));
            memory.updated_at = index;
            memory
        })
        .collect();
    let docs = from_records(records, &SearchOptions::default());
    assert_eq!(docs.len(), 4000);
    assert_eq!(docs[0].memory.updated_at, 5999);
    assert_eq!(docs.last().unwrap().memory.updated_at, 2000);
}
