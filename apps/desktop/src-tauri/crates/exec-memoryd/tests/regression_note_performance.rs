//! Reproducible local digest refresh and complete lexical query measurements.
use exec_memory_protocol::{Actor, MemoryDraft, MemoryScopeKind, RawDraft, Via};
use exec_memoryd::{
    db::{note_access, queries_memory::insert_memory},
    notes::{content_hash, render},
    search::execute_search,
};
use std::{fs, time::Instant};

#[path = "support/memory_v2.rs"]
mod memory_v2;

#[test]
fn warm_five_hundred_note_queries_report_complete_timings() {
    let mut conn = memory_v2::migrated_database();
    let draft = MemoryDraft::tidy(RawDraft {
        title: "Guideline".into(),
        lines: vec!["Use pnpm for repository checks".into()],
        labels: vec!["build".into()],
        applies_when: None,
        refs: vec![],
        scope_kind: MemoryScopeKind::UserGlobal,
        scope_id: None,
    })
    .unwrap();
    let initial = insert_memory(&mut conn, &draft, &Actor::user(), Via::Ui, None).unwrap();
    let store = note_access::store(&conn).unwrap();
    let lane = store.personal_lane().unwrap();
    let template = store.get(&lane, &initial.id).unwrap().note;
    fs::remove_file(initial.path.unwrap()).unwrap();
    for index in 0..500 {
        let mut note = template.clone();
        note.id = format!("mem_{index:08x}-d086-4870-abc6-725251e8a263");
        note.title = format!("Guideline {index}");
        fs::write(lane.path().join(note.filename()), render(&note).unwrap()).unwrap();
    }
    let first = store.catalog(&lane).unwrap();
    assert_eq!(first.entries.len(), 500);
    execute_search(&conn, "pnpm", None, true, 20).unwrap();
    let mut catalog_ms = Vec::new();
    let mut query_ms = Vec::new();
    for _ in 0..10 {
        let start = Instant::now();
        let catalog = store.catalog(&lane).unwrap();
        catalog_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        assert!(catalog.complete);
        assert!(catalog
            .entries
            .iter()
            .all(|entry| content_hash(&fs::read(&entry.path).unwrap()) == entry.content_hash));
        let start = Instant::now();
        let results = execute_search(&conn, "pnpm", None, true, 20).unwrap();
        query_ms.push(start.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(results.len(), 20);
        assert!(results.iter().all(|hit| hit
            .read_ref
            .as_ref()
            .is_some_and(|read| !read.read_token.is_empty())));
    }
    catalog_ms.sort_by(f64::total_cmp);
    query_ms.sort_by(f64::total_cmp);
    println!("500 notes / 10 warm iterations: catalog median {:.2} ms, max {:.2} ms; full lexical query median {:.2} ms, max {:.2} ms", catalog_ms[5], catalog_ms[9], query_ms[5], query_ms[9]);
}
