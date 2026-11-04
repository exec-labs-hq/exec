use super::*;
use crate::orchestration::message::{Authority, Relation};
use crate::store::orchestration::message_fixture::{swarm, Swarm, NOW};
use crate::store::orchestration::{MessageRow, StatusQuery};

fn ready() -> (Swarm, MessageRow, PersonSend) {
    let s = swarm();
    s.store
        .lock_connection()
        .unwrap()
        .execute_batch(
            "UPDATE threads SET kind='task',repository_id=NULL,branch='';
         UPDATE runs SET repository_id=NULL;
         UPDATE conversations SET purpose='personal';
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,created_at,updated_at)
           VALUES('child-chat','thread-1','user-1','Worker','codex',1,1);",
        )
        .unwrap();
    s.store.lock_connection().unwrap().execute(
        "INSERT INTO orchestration_worker_attempts(worker_id,generation,candidate_position,interface_mode,
          harness_id,child_conversation_id,state,started_at_ms,may_have_mutated)
          VALUES(?1,1,0,'managed','codex','child-chat','running',?2,0)",
        (&s.a.id,NOW),
    ).unwrap();
    let question = s.insert(&s.message(
        &s.a,
        &s.root,
        MessageKind::Question,
        "Which refund option?",
        "question",
    ));
    let send = PersonSend {
        run_id: s.run_id.clone(),
        to: s.a.path.clone(),
        kind: MessageKind::Answer,
        text: "a - net refunds against category totals.\nKeep the original CSV.".into(),
        re: Some(question.message_id.clone()),
        interrupt: false,
        key: "answer".into(),
    };
    (s, question, send)
}

fn receipts(s: &Swarm) -> Vec<crate::orchestration::envelope::Envelope> {
    s.store
        .orchestration_status(
            "conversation-1",
            &StatusQuery {
                inbox: true,
                ..Default::default()
            },
            NOW + 3,
        )
        .unwrap()
        .inbox
        .unwrap()
        .entries
        .into_iter()
        .filter(|entry| entry.from.kind == SenderKind::System && entry.kind == MessageKind::Answer)
        .collect()
}

#[test]
fn personal_answer_receipt_reaches_default_parent_inbox_with_canonical_proof_and_no_user_authority()
{
    let (s, question, send) = ready();
    let accepted = s
        .store
        .orchestration_person_send("user-1", &send, NOW + 1)
        .unwrap();
    let entries = receipts(&s);
    assert_eq!(
        entries.len(),
        1,
        "the coordinator needs a native receipt, not a worker's quotation"
    );
    let receipt = &entries[0];
    assert_eq!(
        (receipt.from.kind, receipt.relation, receipt.authority),
        (SenderKind::System, Relation::System, Authority::Advisory)
    );
    assert_eq!(
        receipt.re_message_id.as_deref(),
        Some(question.message_id.as_str())
    );
    assert_eq!(receipt.to_path, s.root.path);
    assert!(receipt.text.contains("Canonical human answer receipt"));
    assert!(receipt.text.contains(&accepted.message.message_id));
    assert!(receipt.text.contains(&send.text));
    let db = s.store.lock_connection().unwrap();
    let (about,acked):(String,i64)=db.query_row(
        "SELECT about_worker_id,COALESCE((SELECT acked_through FROM orchestration_inboxes WHERE worker_id=?2),0)
         FROM orchestration_messages WHERE message_id=?1",(&receipt.id,&s.root.id),|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
    assert_eq!(about, s.a.id);
    assert_eq!(acked, 0);
}

#[test]
fn personal_answer_receipt_replay_and_a_losing_second_answer_never_duplicate_proof() {
    let (s, _, mut send) = ready();
    let first = s
        .store
        .orchestration_person_send("user-1", &send, NOW + 1)
        .unwrap();
    let replay = s
        .store
        .orchestration_person_send("user-1", &send, NOW + 2)
        .unwrap();
    assert!(replay.replayed);
    assert_eq!(first.message.message_id, replay.message.message_id);
    send.key = "another-answer".into();
    assert!(s
        .store
        .orchestration_person_send("user-1", &send, NOW + 3)
        .is_err());
    assert_eq!(receipts(&s).len(), 1);
}

#[test]
fn personal_answer_receipt_excludes_project_foreign_stale_closed_and_non_answer_scopes() {
    for guard in [
        "project",
        "foreign",
        "old-generation",
        "closed-parent",
        "closed-root",
        "archived",
        "pending-stop",
        "wrong-question-parent",
        "directive",
    ] {
        let (s, _, mut send) = ready();
        let db = s.store.lock_connection().unwrap();
        match guard {
            "project" => {
                db.execute(
                    "UPDATE conversations SET purpose=NULL WHERE id='conversation-1'",
                    [],
                )
                .unwrap();
            }
            "old-generation" => {
                db.execute(
                    "UPDATE orchestration_workers SET current_generation=2 WHERE id=?1",
                    [&s.a.id],
                )
                .unwrap();
            }
            "closed-parent" => {
                db.execute(
                    "UPDATE orchestration_workers SET children_closed_at_ms=1 WHERE id=?1",
                    [&s.root.id],
                )
                .unwrap();
            }
            "closed-root" => {
                db.execute("UPDATE runs SET children_closed_at_ms=1", [])
                    .unwrap();
            }
            "archived" => {
                db.execute(
                    "UPDATE conversations SET archived_at=1 WHERE id='conversation-1'",
                    [],
                )
                .unwrap();
            }
            "pending-stop" => {}
            "wrong-question-parent" => {
                db.execute("UPDATE orchestration_messages SET to_worker_id=?1,to_path=?2 WHERE kind='question'",(&s.b.id,&s.b.path)).unwrap();
            }
            "directive" => send.kind = MessageKind::Directive,
            _ => {}
        }
        drop(db);
        if guard == "pending-stop" {
            let preview = s.store.stop_preview("user-1", &s.a.id).unwrap();
            s.store
                .begin_stop_operation("user-1", &s.a.id, &preview.tree_version, NOW)
                .unwrap();
        }
        let user = if guard == "foreign" {
            "other"
        } else {
            "user-1"
        };
        let _ = s.store.orchestration_person_send(user, &send, NOW + 1);
        assert!(receipts(&s).is_empty(), "{guard}");
    }
}

#[test]
fn personal_answer_receipt_never_promotes_a_parent_agents_answer_to_human_proof() {
    let (s, question, send) = ready();
    s.store
        .orchestration_send(
            "conversation-1",
            &crate::orchestration::outgoing::Outgoing {
                to: s.a.path.clone(),
                kind: MessageKind::Answer,
                text: "Use option b".into(),
                re: Some(question.message_id),
                interrupt: false,
                artifacts: vec![],
                outcome: None,
                metrics: None,
                key: "parent-answer".into(),
            },
            None,
            NOW + 1,
        )
        .unwrap();
    assert!(s
        .store
        .orchestration_person_send("user-1", &send, NOW + 2)
        .is_err());
    assert!(receipts(&s).is_empty());
}

#[test]
fn personal_answer_receipt_and_question_resolution_rollback_together() {
    let (s, question, send) = ready();
    s.store.lock_connection().unwrap().execute_batch(
        "CREATE TRIGGER receipt_fault BEFORE INSERT ON orchestration_messages
         WHEN NEW.from_kind='system' AND NEW.kind='answer' BEGIN SELECT RAISE(ABORT,'receipt fault'); END;"
    ).unwrap();
    assert!(s
        .store
        .orchestration_person_send("user-1", &send, NOW + 1)
        .is_err());
    let db = s.store.lock_connection().unwrap();
    let (resolution, answers): (Option<String>, i64) = db
        .query_row(
            "SELECT resolution,(SELECT COUNT(*) FROM orchestration_messages WHERE kind='answer')
         FROM orchestration_messages WHERE message_id=?1",
            [&question.message_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!((resolution, answers), (None, 0));
}

#[test]
fn personal_answer_receipt_skill_identifies_scoped_native_proof_within_budget() {
    let text = include_str!("../../orchestration/skills/personal-coordinator/SKILL.md");
    assert!(text.contains("Canonical human answer receipt"));
    assert!(text.contains("scoped to that question"));
    assert!(text.len() <= 5000);
    assert!(
        text.contains("produced relative artifact paths") && text.contains("structured result")
    );
}
