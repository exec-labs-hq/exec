#![allow(clippy::unwrap_used, clippy::expect_used)]
//! The picker catalog: 10-minute copy, last-good copy in app data, never for a purchase.
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use serde_json::{json, Value};

use super::picker::{resolve, resolve_with_refresh, LastGood, PickerCache, TTL};

fn catalog(tag: &str) -> Value {
    json!({"default":tag,"models":[{"ref":tag,"modes":["create"],"max_refs":0,"params":{}}]})
}

fn last_good() -> (LastGood, std::path::PathBuf) {
    let directory = std::env::temp_dir().join(format!("picker-{}", uuid::Uuid::new_v4()));
    (
        LastGood {
            directory: directory.clone(),
        },
        directory,
    )
}

fn offline() -> ServiceError {
    ServiceError::new(
        "cloud_unavailable",
        "Couldn't load your workspace. Try again.",
        true,
    )
}

async fn fetched(
    calls: &AtomicUsize,
    result: Result<Value, ServiceError>,
) -> Result<Value, ServiceError> {
    calls.fetch_add(1, Ordering::AcqRel);
    result
}

#[tokio::test]
async fn a_copy_younger_than_ten_minutes_is_served_without_a_request_and_an_older_one_is_refetched()
{
    let (last, directory) = last_good();
    let cache = PickerCache::default();
    let calls = AtomicUsize::new(0);
    let start = Instant::now();
    let first = resolve(
        &cache,
        &last,
        "u1",
        start,
        fetched(&calls, Ok(catalog("a"))),
    )
    .await
    .unwrap();
    assert_eq!(first, catalog("a"));
    let again = resolve(
        &cache,
        &last,
        "u1",
        start + TTL - Duration::from_secs(1),
        fetched(&calls, Ok(catalog("b"))),
    )
    .await
    .unwrap();
    assert_eq!(again, catalog("a"));
    assert_eq!(calls.load(Ordering::Acquire), 1);
    let stale = resolve(
        &cache,
        &last,
        "u1",
        start + TTL,
        fetched(&calls, Ok(catalog("b"))),
    )
    .await
    .unwrap();
    assert_eq!(stale, catalog("b"));
    assert_eq!(calls.load(Ordering::Acquire), 2);
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn another_user_never_sees_a_cached_copy() {
    let (last, directory) = last_good();
    let cache = PickerCache::default();
    let calls = AtomicUsize::new(0);
    let now = Instant::now();
    resolve(
        &cache,
        &last,
        "u1",
        now,
        fetched(&calls, Ok(catalog("mine"))),
    )
    .await
    .unwrap();
    let theirs = resolve(
        &cache,
        &last,
        "u2",
        now,
        fetched(&calls, Ok(catalog("theirs"))),
    )
    .await
    .unwrap();
    assert_eq!(theirs, catalog("theirs"));
    assert_eq!(calls.load(Ordering::Acquire), 2);
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn offline_serves_the_last_good_copy_of_the_same_user_only() {
    let (last, directory) = last_good();
    let calls = AtomicUsize::new(0);
    let now = Instant::now();
    // A first process lifetime stores the copy on success.
    resolve(
        &PickerCache::default(),
        &last,
        "u1",
        now,
        fetched(&calls, Ok(catalog("kept"))),
    )
    .await
    .unwrap();
    // A fresh process (empty memory) is offline.
    let offline_copy = resolve(
        &PickerCache::default(),
        &last,
        "u1",
        now,
        fetched(&calls, Err(offline())),
    )
    .await
    .unwrap();
    assert_eq!(offline_copy, catalog("kept"));
    let other = resolve(
        &PickerCache::default(),
        &last,
        "u2",
        now,
        fetched(&calls, Err(offline())),
    )
    .await;
    assert_eq!(other.unwrap_err().code, "cloud_unavailable");
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn an_account_failure_never_falls_back_to_a_stored_copy() {
    let (last, directory) = last_good();
    let calls = AtomicUsize::new(0);
    let now = Instant::now();
    resolve(
        &PickerCache::default(),
        &last,
        "u1",
        now,
        fetched(&calls, Ok(catalog("kept"))),
    )
    .await
    .unwrap();
    for code in ["signed_out", "account_changed"] {
        let failure = ServiceError::new(code, "x", false);
        let result = resolve(
            &PickerCache::default(),
            &last,
            "u1",
            now,
            fetched(&calls, Err(failure)),
        )
        .await;
        assert_eq!(result.unwrap_err().code, code);
    }
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn a_malformed_stored_copy_is_ignored_and_the_failure_is_reported() {
    let (last, directory) = last_good();
    let calls = AtomicUsize::new(0);
    let now = Instant::now();
    resolve(
        &PickerCache::default(),
        &last,
        "u1",
        now,
        fetched(&calls, Ok(catalog("kept"))),
    )
    .await
    .unwrap();
    for entry in std::fs::read_dir(&directory).unwrap() {
        std::fs::write(entry.unwrap().path(), b"{\"models\":[]}").unwrap();
    }
    let result = resolve(
        &PickerCache::default(),
        &last,
        "u1",
        now,
        fetched(&calls, Err(offline())),
    )
    .await;
    assert_eq!(result.unwrap_err().code, "cloud_unavailable");
    let _ = std::fs::remove_dir_all(directory);
}

#[tokio::test]
async fn force_refresh_bypasses_ten_minute_cache_and_updates_stored_copy() {
    let (last, directory) = last_good();
    let cache = PickerCache::default();
    let calls = AtomicUsize::new(0);
    let now = Instant::now();
    let first = resolve(
        &cache,
        &last,
        "u1",
        now,
        fetched(&calls, Ok(catalog("old"))),
    )
    .await
    .unwrap();
    assert_eq!(first, catalog("old"));
    let fresh = resolve_with_refresh(
        &cache,
        &last,
        "u1",
        now + Duration::from_secs(10),
        true,
        fetched(&calls, Ok(catalog("new"))),
    )
    .await
    .unwrap();
    assert_eq!(fresh, catalog("new"));
    assert_eq!(calls.load(Ordering::Acquire), 2);
    let cached = resolve(
        &cache,
        &last,
        "u1",
        now + Duration::from_secs(20),
        fetched(&calls, Ok(catalog("unused"))),
    )
    .await
    .unwrap();
    assert_eq!(cached, catalog("new"));
    assert_eq!(calls.load(Ordering::Acquire), 2);
    let _ = std::fs::remove_dir_all(directory);
}
