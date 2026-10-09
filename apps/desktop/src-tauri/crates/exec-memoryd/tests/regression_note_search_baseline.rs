//! Offline query parity against the actual pre-cutover SQL implementation.
#[path = "support/memory_v2.rs"]
mod memory_v2;
use exec_memory_protocol::{Actor, MemoryScopeKind, MemoryStatus, Via};
use exec_memoryd::{
    db::{queries_memory::insert_memory_text, queries_memory_state::archive_memory},
    search::searcher::{execute_search_v2, SearchOptions},
};

#[test]
fn fifty_queries_preserve_the_recorded_sql_top_result() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("golden/note_search_baseline.json")).unwrap();
    let mut conn = memory_v2::migrated_database();
    for note in fixture["notes"].as_array().unwrap() {
        let record = insert_memory_text(
            &mut conn,
            MemoryScopeKind::UserGlobal,
            None,
            note["title"].as_str().unwrap(),
            note["body"].as_str().unwrap(),
            &[note["label"].as_str().unwrap()],
        )
        .unwrap();
        if note["archived"].as_bool().unwrap() {
            archive_memory(&mut conn, &record.id, &Actor::user(), Via::Ui).unwrap();
        }
    }
    let cases = fixture["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 50);
    for case in cases {
        let labels = case["labels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|label| label.as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        let status = if case["status"] == "archived" {
            MemoryStatus::Archived
        } else {
            MemoryStatus::Active
        };
        let page = execute_search_v2(
            &conn,
            &SearchOptions {
                query: case["query"].as_str().unwrap(),
                include_global: true,
                status: Some(status),
                labels: &labels,
                limit: Some(5),
                ..Default::default()
            },
        )
        .unwrap();
        let top = page.results.first().map(|result| result.title.as_str());
        assert_eq!(top, case["top"].as_str(), "query: {}", case["query"]);
        for result in page.results {
            assert!(!result.read_ref.unwrap().read_token.is_empty());
        }
    }
}
