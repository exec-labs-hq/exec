use super::{DisplaySnapshot, NotificationWrite};
use crate::store::tests::store_with_conversation;
const NOW: i64 = 1_757_000_000_000;
fn write(subject: &str) -> NotificationWrite {
    NotificationWrite{kind:"loops.run.blocked".into(),dedupe_key:format!("proof:{subject}"),subject_kind:"run".into(),subject_id:subject.into(),group_key:None,project_id:Some("repository-1".into()),reason_code:None,params:r#"{"loopName":"Nightly","title":"Bearer sk-secret123456789 completed","issue":"token=abcdefghijklmno","next":"Open Run."}"#.into(),item_count:1,occurred_at_ms:NOW}
}
#[test]
fn a_single_banner_claim_is_owned_recent_and_consumed_before_delivery() {
    let store = store_with_conversation();
    store.lock_connection().unwrap().execute("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-2','other@example.invalid',1,1)",[]).unwrap();
    for id in ["a", "b"] {
        store
            .upsert_notification("user-1", "", &write(id), NOW)
            .unwrap();
    }
    store
        .upsert_notification("user-2", "", &write("foreign"), NOW)
        .unwrap();
    store
        .upsert_notification("user-1", "", &write("old"), NOW - 1_800_001)
        .unwrap();
    let first = store
        .claim_one_notification_banner("user-1", 1_800_000, NOW)
        .unwrap();
    assert_eq!(first.len(), 1);
    let second = store
        .claim_one_notification_banner("user-1", 1_800_000, NOW)
        .unwrap();
    assert_eq!(second.len(), 1);
    assert_ne!(first[0].id, second[0].id);
    assert!(store
        .claim_one_notification_banner("user-1", 1_800_000, NOW)
        .unwrap()
        .is_empty());
    assert_eq!(
        store
            .list_notifications("user-1", "", super::InboxFilter::All, None, None)
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        store
            .claim_one_notification_banner("user-2", 1_800_000, NOW)
            .unwrap()
            .len(),
        1
    );
}
#[test]
fn loop_display_is_saved_redacted_and_bounded_for_both_surfaces() {
    let store = store_with_conversation();
    let mut fact = write("safe");
    fact.params=serde_json::json!({"loopName":"Nightly","title":"Bearer sk-secret123456789 completed","issue":"token=abcdefghijklmno","next":"Open Run. ".repeat(100)}).to_string();
    store.upsert_notification("user-1", "", &fact, NOW).unwrap();
    let rows = store
        .list_notifications("user-1", "", super::InboxFilter::All, None, None)
        .unwrap();
    let display = DisplaySnapshot::from_saved(&rows[0].params).unwrap();
    assert!(!display.title.contains("sk-secret"));
    assert!(!display.native_body.contains("abcdefghijklmno"));
    assert!(display.title.chars().count() <= 120);
    assert!(display.native_body.chars().count() <= 120);
    assert!(display.inbox_body.chars().count() <= 400);
    let claimed = store
        .claim_notification_banners("user-1", 1_800_000, NOW)
        .unwrap();
    assert_eq!(
        DisplaySnapshot::from_saved(&claimed[0].params)
            .unwrap()
            .native_body,
        display.native_body
    );
}
