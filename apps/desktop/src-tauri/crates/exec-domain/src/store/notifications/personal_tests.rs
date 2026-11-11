//! Personal task notices come from durable worker state and nothing else.
use super::*;
use crate::orchestration::message::{MessageKind, Resolution};
use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};
use crate::store::orchestration::resolve_question;

pub(super) fn personal() -> Swarm {
    let s = swarm();
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET kind='task',repository_id=NULL,branch='';
             UPDATE runs SET repository_id=NULL;
             UPDATE conversations SET purpose='personal' WHERE id='conversation-1';
             INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
               interface_mode,harness_id,state,may_have_mutated)
               VALUES('worker-a',1,0,'managed','codex','running',0),
                     ('worker-b',1,0,'managed','codex','running',0);",
        )
        .unwrap();
    s
}

fn pass(s: &Swarm) -> usize {
    s.store
        .reconcile_personal_notifications("user-1", NOW + 5)
        .unwrap()
}

fn rows(s: &Swarm, kind: &str) -> Vec<(String, Option<i64>)> {
    s.store
        .lock_connection()
        .unwrap()
        .prepare("SELECT id,resolved_at_ms FROM notifications WHERE kind=?1 ORDER BY id")
        .unwrap()
        .query_map([kind], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn ask(s: &Swarm, key: &str) -> String {
    s.insert(&s.message(
        &s.a,
        &s.root,
        MessageKind::Question,
        "Use /Users/me/.ssh/id_rsa?",
        key,
    ))
    .message_id
}

const ASK: &str = "personal.work.needs_answer";

#[test]
fn working_and_queued_progress_never_becomes_a_row() {
    let s = personal();
    s.insert(&s.message(&s.a, &s.root, MessageKind::Status, "halfway", "p1"));
    assert_eq!(pass(&s), 0);
    assert_eq!(s.count("SELECT COUNT(*) FROM notifications"), 0);
}

#[test]
fn an_open_question_is_one_alert_that_dedupes_across_passes() {
    let s = personal();
    let question = ask(&s, "q1");
    assert_eq!(pass(&s), 1);
    pass(&s);
    pass(&s);
    let found = rows(&s, ASK);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].1, None);
    let (partition, params, group): (String, String, String) = s
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT organization_id,params,group_key FROM notifications WHERE kind=?1",
            [ASK],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(partition, "");
    assert_eq!(group, "personal:thread-1");
    assert!(params.contains(&question) && params.contains("worker-a"));
    // The words appear once, in the saved display. The banner never has them.
    let display = DisplaySnapshot::from_saved(&params).unwrap();
    assert!(display.inbox_body.contains("id_rsa"));
    assert!(!display.native_body.contains("id_rsa") && !display.title.contains("id_rsa"));
}

#[test]
fn every_way_a_question_ends_resolves_its_alert() {
    for resolution in [
        Resolution::Answered,
        Resolution::Expired,
        Resolution::Stopped,
        Resolution::Retried,
    ] {
        let s = personal();
        let question = ask(&s, "q1");
        pass(&s);
        resolve_question(
            &s.store.lock_connection().unwrap(),
            &question,
            resolution,
            NOW + 1,
        )
        .unwrap();
        assert_eq!(pass(&s), 0, "{resolution:?}");
        assert_eq!(rows(&s, ASK)[0].1, Some(NOW + 5), "{resolution:?}");
    }
}

#[test]
fn a_failed_read_never_resolves_an_open_alert() {
    let s = personal();
    ask(&s, "q1");
    pass(&s);
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            // The failed read then fails inside the same pass.
            "ALTER TABLE orchestration_worker_attempts RENAME COLUMN failure_code TO failure_code_lost",
            [],
        )
        .unwrap();
    assert!(s
        .store
        .reconcile_personal_notifications("user-1", NOW + 9)
        .is_err());
    assert_eq!(rows(&s, ASK)[0].1, None);
}

#[test]
fn restart_recovers_a_lost_snapshot_from_durable_state() {
    let s = personal();
    ask(&s, "q1");
    pass(&s);
    s.store
        .lock_connection()
        .unwrap()
        .execute("DELETE FROM notifications", [])
        .unwrap();
    assert_eq!(pass(&s), 1);
    assert_eq!(rows(&s, ASK).len(), 1);
}

#[test]
fn a_retried_failure_resolves_and_a_stopped_worker_never_alerts() {
    let s = personal();
    let db = s.store.lock_connection().unwrap();
    db.execute_batch(
        "UPDATE orchestration_worker_attempts SET state='failed',ended_at_ms=1700000000000 WHERE worker_id='worker-a';
         UPDATE orchestration_workers SET state='failed' WHERE id='worker-a';
         UPDATE orchestration_worker_attempts SET state='stopped',ended_at_ms=1700000000000 WHERE worker_id='worker-b';
         UPDATE orchestration_workers SET state='stopped' WHERE id='worker-b';",
    )
    .unwrap();
    drop(db);
    assert_eq!(pass(&s), 1);
    assert_eq!(rows(&s, "personal.work.failed").len(), 1);
    s.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,
           interface_mode,harness_id,state,may_have_mutated) VALUES('worker-a',2,0,'managed','codex','running',0);
         UPDATE orchestration_workers SET state='active',current_generation=2 WHERE id='worker-a';",
    ).unwrap();
    assert_eq!(pass(&s), 0);
    assert_eq!(rows(&s, "personal.work.failed")[0].1, Some(NOW + 5));
}

fn finish(s: &Swarm) {
    s.insert(&s.message(
        &s.a,
        &s.root,
        MessageKind::Result,
        "Done, see /Users/me/out.md",
        "r1",
    ));
    s.store.lock_connection().unwrap().execute_batch(
        "UPDATE orchestration_worker_attempts SET state='succeeded',ended_at_ms=1700000000000 WHERE worker_id='worker-a';
         UPDATE orchestration_workers SET state='completed' WHERE id='worker-a';",
    ).unwrap();
}

#[test]
fn a_finished_result_is_not_a_notification_and_old_ones_are_removed() {
    let s = personal();
    finish(&s);
    assert_eq!(pass(&s), 0);
    assert!(rows(&s, "personal.work.ready").is_empty());
    // A row written by an earlier version is removed on the next pass.
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            "INSERT INTO notifications(id,user_id,organization_id,shape,source,kind,severity,dedupe_key,
               subject_kind,subject_id,params,item_count,version,occurred_at_ms,observed_at_ms)
             VALUES('old','user-1','','event','personal','personal.work.ready','info','old','result','r','{}',1,1,1,1)",
            [],
        )
        .unwrap();
    pass(&s);
    assert!(rows(&s, "personal.work.ready").is_empty());
    let banners = s
        .store
        .claim_notification_banners("user-1", 3_600_000, NOW + 6)
        .unwrap();
    assert!(banners.is_empty(), "a finished result must stay silent");
    ask(&s, "q-late");
    // The question belongs to a finished worker: still no alert.
    assert_eq!(pass(&s), 0);
}

#[test]
fn only_actionable_personal_alerts_may_interrupt() {
    let s = personal();
    finish(&s);
    ask(&s, "q1");
    s.store.lock_connection().unwrap().execute_batch(
        "UPDATE orchestration_workers SET state='active' WHERE id='worker-a';
         UPDATE orchestration_worker_attempts SET state='running',ended_at_ms=NULL WHERE worker_id='worker-a'").unwrap();
    pass(&s);
    let banners = s
        .store
        .claim_notification_banners("user-1", 3_600_000, NOW + 6)
        .unwrap();
    assert_eq!(
        banners.iter().map(|b| b.kind.as_str()).collect::<Vec<_>>(),
        vec![ASK]
    );
    let display = DisplaySnapshot::from_saved(&banners[0].params).unwrap();
    assert_eq!(display.title, "A task needs your answer");
    assert!(!display.native_body.contains("/Users"));
}

#[test]
fn archived_foreign_and_project_chats_produce_nothing() {
    let s = personal();
    ask(&s, "q1");
    s.store
        .lock_connection()
        .unwrap()
        .execute(
            "UPDATE conversations SET archived_at=5 WHERE id='conversation-1'",
            [],
        )
        .unwrap();
    assert_eq!(pass(&s), 0);
    assert_eq!(
        s.store
            .reconcile_personal_notifications("user-2", NOW)
            .unwrap(),
        0
    );
    let project = swarm();
    ask(&project, "q1");
    assert_eq!(
        project
            .store
            .reconcile_personal_notifications("user-1", NOW)
            .unwrap(),
        0
    );
}

struct Counting(std::sync::atomic::AtomicUsize);
impl crate::loops::schedule::notifications::LoopNotificationDelivery for Counting {
    fn deliver<'a>(
        &'a self,
        _: &'a std::sync::Arc<crate::store::Store>,
        _: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), &'static str>> + Send + 'a>>
    {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        Box::pin(async { Ok(()) })
    }
}

#[tokio::test]
async fn the_existing_notification_pass_produces_personal_rows_before_delivery() {
    let s = personal();
    ask(&s, "q1");
    let delivery = Counting(Default::default());
    let outcome =
        crate::loops::schedule::notifications::notification_pass(&delivery, &s.store, "user-1")
            .await;
    assert_eq!(outcome, Ok(()));
    assert_eq!(rows(&s, ASK).len(), 1);
    assert_eq!(delivery.0.load(std::sync::atomic::Ordering::SeqCst), 1);
}
