//! Tests for `queries.rs`, against an in-memory browser store.

use super::*;
use crate::browser::profile::store::BrowserStore;

fn visit(url: &str, title: &str, at_ms: i64) -> Visit {
    Visit {
        url: url.to_owned(),
        title: title.to_owned(),
        at_ms,
    }
}

fn all(store: &BrowserStore) -> Vec<HistoryEntry> {
    store.with(|c| list(c, "", None, MAX_PAGE)).unwrap()
}

#[test]
fn repeat_visits_count_up_and_keep_the_last_real_title() {
    let store = BrowserStore::in_memory();
    store
        .with(|c| {
            record_visits(
                c,
                &[
                    visit("https://a.com/", "A", 1),
                    visit("https://a.com/", "", 5),
                    visit("https://b.com/", "B", 3),
                ],
            )
        })
        .unwrap();

    let rows = all(&store);
    assert_eq!(rows[0].url, "https://a.com/");
    assert_eq!(
        (
            rows[0].title.as_str(),
            rows[0].visit_count,
            rows[0].last_visit_ms
        ),
        ("A", 2, 5)
    );
    assert_eq!(rows[1].url, "https://b.com/");
}

#[test]
fn pages_walk_backwards_in_time() {
    let store = BrowserStore::in_memory();
    let visits: Vec<Visit> = (1..=5)
        .map(|i| visit(&format!("https://{i}.com/"), "", i))
        .collect();
    store.with(|c| record_visits(c, &visits)).unwrap();

    let first = store.with(|c| list(c, "", None, 2)).unwrap();
    let second = store
        .with(|c| list(c, "", Some(first[1].last_visit_ms), 2))
        .unwrap();

    assert_eq!(
        first.iter().map(|e| e.last_visit_ms).collect::<Vec<_>>(),
        vec![5, 4]
    );
    assert_eq!(
        second.iter().map(|e| e.last_visit_ms).collect::<Vec<_>>(),
        vec![3, 2]
    );
}

#[test]
fn search_matches_title_or_address_and_treats_wildcards_literally() {
    let store = BrowserStore::in_memory();
    store
        .with(|c| {
            record_visits(
                c,
                &[
                    visit("https://docs.rs/", "Rust docs", 1),
                    visit("https://x.com/100%", "Percent", 2),
                    visit("https://other.com/", "Other", 3),
                ],
            )
        })
        .unwrap();

    let rust = store.with(|c| list(c, "rust", None, 10)).unwrap();
    let percent = store.with(|c| list(c, "100%", None, 10)).unwrap();
    let wildcard = store.with(|c| list(c, "_", None, 10)).unwrap();

    assert_eq!(rust.len(), 1);
    assert_eq!(percent[0].title, "Percent");
    assert!(wildcard.is_empty());
}

#[test]
fn suggestions_rank_host_prefix_matches_first() {
    let store = BrowserStore::in_memory();
    store
        .with(|c| {
            record_visits(
                c,
                &[
                    visit("https://news.site/github-trending", "Trending", 9),
                    visit("https://www.github.com/", "GitHub", 1),
                ],
            )
        })
        .unwrap();

    let suggestions = store.with(|c| suggest(c, "git")).unwrap();

    assert_eq!(suggestions[0].url, "https://www.github.com/");
    assert_eq!(suggestions.len(), 2);
    assert!(store.with(|c| suggest(c, "  ")).unwrap().is_empty());
}

#[test]
fn prune_drops_expired_rows_and_enforces_the_cap() {
    let store = BrowserStore::in_memory();
    let now = RETENTION_MS * 2;
    store
        .with(|c| {
            record_visits(
                c,
                &[
                    visit("https://old.com/", "", now - RETENTION_MS - 1),
                    visit("https://new.com/", "", now),
                ],
            )
        })
        .unwrap();

    store.with(|c| prune(c, now)).unwrap();

    let rows = all(&store);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].url, "https://new.com/");
}

#[test]
fn import_merge_never_lowers_counts_or_rewinds_visits() {
    let store = BrowserStore::in_memory();
    store
        .with(|c| record_visits(c, &[visit("https://a.com/", "Mine", 10)]))
        .unwrap();
    let imported = HistoryEntry {
        url: "https://a.com/".to_owned(),
        title: "Theirs".to_owned(),
        visit_count: 7,
        last_visit_ms: 4,
    };

    store.with(|c| merge_entries(c, &[imported])).unwrap();

    let row = &all(&store)[0];
    assert_eq!(
        (row.title.as_str(), row.visit_count, row.last_visit_ms),
        ("Mine", 7, 10)
    );
}

#[test]
fn delete_and_clear_remove_rows() {
    let store = BrowserStore::in_memory();
    store
        .with(|c| {
            record_visits(
                c,
                &[
                    visit("https://a.com/", "", 1),
                    visit("https://b.com/", "", 2),
                ],
            )
        })
        .unwrap();

    store.with(|c| delete_url(c, "https://a.com/")).unwrap();
    assert_eq!(all(&store).len(), 1);
    store.with(|c| clear(c)).unwrap();
    assert!(all(&store).is_empty());
}

#[test]
fn merging_the_same_rows_again_changes_and_reports_nothing() {
    let store = BrowserStore::in_memory();
    let entry = |count: i64, at: i64| HistoryEntry {
        url: "https://a.com/".to_owned(),
        title: "A".to_owned(),
        visit_count: count,
        last_visit_ms: at,
    };

    assert_eq!(store.with(|c| merge_entries(c, &[entry(2, 5)])).unwrap(), 1);
    assert_eq!(store.with(|c| merge_entries(c, &[entry(2, 5)])).unwrap(), 0);
    assert_eq!(store.with(|c| merge_entries(c, &[entry(3, 9)])).unwrap(), 1);
    assert_eq!(
        (all(&store)[0].visit_count, all(&store)[0].last_visit_ms),
        (3, 9)
    );
}
