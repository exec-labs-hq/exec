//! S09 durable native service proof, without provider execution.
use super::personal_lifetime_fixture::{Fixture, NOW};
use super::role_snapshot::sha256_hex;
use super::service::DelegateRequest;
use super::service_delegate_fixture::role;
use rusqlite::params;
const REPORT_BYTES: usize = 32_768;

#[test]
fn personal_lifetime_150_native_delegates_keep_reports_and_identity_across_days_and_reopen() {
    let mut fixture = Fixture::new();
    let chat = fixture.chat("Long-lived personal work");
    let mut saved = Vec::new();
    for index in 0..150 {
        if index == 100 {
            fixture.reopen();
            fixture.same_run(&chat, NOW + index * 3_600_000);
            assert_eq!(fixture.count("SELECT COUNT(*) FROM orchestration_workers WHERE run_id=?1 AND item_key IS NOT NULL",&chat.run),100);
        }
        let now = NOW + index * 3_600_000;
        fixture.same_run(&chat, now);
        let name = format!("burst_{index:03}");
        let (worker, conversation) = fixture.start(&chat, &name, "investigator", now);
        let prefix = format!("Result for {name}\n");
        let body = format!("{prefix}{}", "x".repeat(REPORT_BYTES - prefix.len()));
        let report = fixture
            .finish(&worker, &conversation, &body, now + 2)
            .unwrap();
        saved.push((worker, report, sha256_hex(&body)));
    }
    fixture.same_run(&chat, NOW + 7 * 86_400_000);
    let db = fixture.store.lock_connection().unwrap();
    let retained: (i64, i64, i64) = db
        .query_row(
            "SELECT COUNT(*),SUM(bytes),SUM(chars) FROM orchestration_reports WHERE run_id=?1",
            [&chat.run],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(retained, (150, 4_915_200, 4_915_200));
    let facts:(i64,i64,i64) = db.query_row("SELECT COUNT(*),COUNT(DISTINCT worker.item_key),COUNT(DISTINCT worker.request_sha256)
        FROM orchestration_workers AS worker JOIN orchestration_worker_attempts AS attempt ON attempt.worker_id=worker.id
        WHERE worker.run_id=?1 AND worker.item_key IS NOT NULL AND attempt.state='succeeded'",[&chat.run],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?))).unwrap();
    assert_eq!(facts, (150, 150, 150));
    let sources:i64=db.query_row("SELECT COUNT(*) FROM orchestration_messages WHERE run_id=?1 AND kind='result' AND result_source='reported' AND outcome='ok' AND report_id IS NOT NULL",[&chat.run],|row|row.get(0)).unwrap();
    assert_eq!(sources, 150);
    assert!(db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .query([])
        .unwrap()
        .next()
        .unwrap()
        .is_none());
    drop(db);
    for index in [0, 99, 149] {
        let (_, report, expected_hash) = &saved[index];
        let (mut body, mut offset) = (String::new(), 0);
        loop {
            let page = fixture.service.report(&chat.id, report, offset).unwrap();
            assert_eq!(&page.sha256, expected_hash);
            assert!(page.text.chars().count() <= super::report::READ_PAGE_CHARS);
            body.push_str(&page.text);
            match page.next_offset {
                Some(next) => offset = next,
                None => break,
            }
        }
        assert_eq!(body.len(), REPORT_BYTES);
        assert_eq!(&sha256_hex(&body), expected_hash);
    }
    assert_eq!(
        fixture
            .service
            .catalog(&chat.id, NOW + 7 * 86_400_000)
            .unwrap()
            .capacity
            .run_budget_left,
        850
    );
    let replay = fixture.delegate(&chat, "burst_000", "investigator", NOW + 7 * 86_400_000);
    assert_eq!(replay.receipts[0].worker_id, saved[0].0);
    fixture
        .store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE runs SET item_budget=150 WHERE id=?1",
            params![chat.run],
        )
        .unwrap();
    let mut item = role("forced_limit", "investigator");
    item.key = Some("forced_limit".into());
    let refusal = fixture
        .service
        .delegate(
            &chat.id,
            &DelegateRequest {
                items: vec![item],
                window: None,
            },
            NOW + 7 * 86_400_000,
        )
        .unwrap_err();
    assert_eq!(refusal.code, "run_budget_exceeded");
    assert_eq!(refusal.details["budgetLeft"], 0);
    assert!(!refusal.retryable);
    assert_eq!(
        fixture.count(
            "SELECT COUNT(*) FROM orchestration_workers WHERE run_id=?1 AND item_key IS NOT NULL",
            &chat.run
        ),
        150
    );
    assert_eq!(
        fixture.count(
            "SELECT COUNT(*) FROM orchestration_queued_requests WHERE parent_run_id=?1",
            &chat.run
        ),
        0
    );
    fixture.same_run(&chat, NOW + 8 * 86_400_000);
}
