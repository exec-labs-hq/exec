use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use super::message::{MessageKind, SenderKind};
use super::service::{OrchestrationService, WaitReason, WaitRequest};
use crate::store::orchestration::message_fixture::{Agent, Swarm, NOW};
use crate::store::orchestration::send_fixture::{bound_swarm, conversation_of, outgoing};

fn service_of(swarm: Swarm) -> (OrchestrationService, Swarm) {
    // The service and the fixture must share one store, so the fixture hands it over.
    let store = swarm.store.clone();
    (
        OrchestrationService::new(store.clone(), super::service_fixture::ports(&store).0),
        swarm,
    )
}

fn request(ms: u64) -> WaitRequest {
    WaitRequest {
        timeout_ms: Some(ms),
        kinds: None,
    }
}

fn wait_as(
    service: &OrchestrationService,
    swarm: &Swarm,
    agent: &Agent,
    request: &WaitRequest,
) -> super::service::WaitResult {
    service
        .wait(&conversation_of(swarm, agent), request, |_| {})
        .unwrap()
}

#[test]
fn a_message_already_waiting_ends_a_wait_at_once() {
    let (service, swarm) = service_of(bound_swarm());
    service
        .send(
            &conversation_of(&swarm, &swarm.a),
            &outgoing("parent", MessageKind::Question, "q1"),
            None,
            NOW,
        )
        .unwrap();

    let started = Instant::now();
    let done = wait_as(&service, &swarm, &swarm.root, &request(5_000));

    assert!(done.ready && done.reason == WaitReason::Message);
    assert_eq!((done.unread, done.summary.len()), (1, 1));
    assert_eq!(
        (done.summary[0].from.as_str(), done.summary[0].kind),
        ("/root/a", MessageKind::Question)
    );
    assert!(started.elapsed() < Duration::from_millis(500));
}

#[test]
fn a_parked_wait_wakes_when_a_message_is_committed_for_it() {
    let (service, swarm) = service_of(bound_swarm());
    let service = Arc::new(service);
    let waiting = service.clone();
    let conversation = conversation_of(&swarm, &swarm.root);
    let handle = thread::spawn(move || {
        waiting
            .wait(&conversation, &request(10_000), |_| {})
            .unwrap()
    });
    thread::sleep(Duration::from_millis(100));

    let started = Instant::now();
    service
        .send(
            &conversation_of(&swarm, &swarm.a),
            &outgoing("parent", MessageKind::Hint, "h1"),
            None,
            NOW,
        )
        .unwrap();
    let done = handle.join().unwrap();

    assert_eq!(done.reason, WaitReason::Message);
    assert!(
        started.elapsed() < Duration::from_millis(1_000),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn only_wanted_kinds_wake_a_wait_but_a_person_always_does() {
    let (service, swarm) = service_of(bound_swarm());
    service
        .send(
            &conversation_of(&swarm, &swarm.a),
            &outgoing("parent", MessageKind::Hint, "h1"),
            None,
            NOW,
        )
        .unwrap();
    let only_results = WaitRequest {
        timeout_ms: Some(1_000),
        kinds: Some(vec![MessageKind::Result]),
    };

    let quiet = wait_as(&service, &swarm, &swarm.root, &only_results);
    assert!(!quiet.ready && quiet.reason == WaitReason::Timeout);
    assert_eq!(quiet.unread, 1, "unread still counts what did not wake it");

    swarm.exec(
        "INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,authority,text,artifacts_json,idempotency_key,created_at_ms)
         VALUES('msg_user',?1,99,'user','user',?2,'/root','user','hint','directive','hi','[]','u1',1)",
        rusqlite::params![swarm.run_id, swarm.root.id],
    );
    let person = wait_as(&service, &swarm, &swarm.root, &only_results);
    assert!(person.ready && person.reason == WaitReason::UserInput);
    assert_eq!(SenderKind::User.as_str(), "user");
}

#[test]
fn a_wait_times_out_and_is_bounded_in_what_it_may_ask_for() {
    let (service, swarm) = service_of(bound_swarm());
    let started = Instant::now();
    let done = wait_as(&service, &swarm, &swarm.a, &request(1_000));
    assert!(!done.ready && done.reason == WaitReason::Timeout);
    assert!(started.elapsed() >= Duration::from_millis(950));
    for bad in [0, 999, 30_001] {
        let refused = service
            .wait(&conversation_of(&swarm, &swarm.a), &request(bad), |_| {})
            .unwrap_err();
        assert_eq!(refused.details["field"], "timeoutMs", "{bad}");
    }
    let unknown = service
        .wait("conversation-none", &request(1_000), |_| {})
        .unwrap_err();
    assert_eq!(unknown.code, "not_found");
}

#[test]
fn a_cancelled_wait_ends_as_closing() {
    let (service, swarm) = service_of(bound_swarm());
    let service = Arc::new(service);
    let waiting = service.clone();
    let conversation = conversation_of(&swarm, &swarm.a);
    let (hand_over, receive) = std::sync::mpsc::channel();
    let handle = thread::spawn(move || {
        waiting
            .wait(&conversation, &request(10_000), |canceller| {
                hand_over.send(canceller).unwrap()
            })
            .unwrap()
    });
    receive.recv().unwrap().cancel();
    let done = handle.join().unwrap();
    assert!(!done.ready && done.reason == WaitReason::Closing);
}

#[test]
fn a_finished_agent_is_told_it_is_closing() {
    let (service, swarm) = service_of(bound_swarm());
    swarm.exec(
        "UPDATE orchestration_workers SET turn_phase = 'settling' WHERE id = ?1",
        rusqlite::params![swarm.a.id],
    );
    let done = wait_as(&service, &swarm, &swarm.a, &request(5_000));
    assert!(done.ready && done.reason == WaitReason::Closing);
}

#[test]
fn unread_counts_what_the_trailer_reports() {
    let (service, swarm) = service_of(bound_swarm());
    let root = conversation_of(&swarm, &swarm.root);
    assert_eq!(service.unread(&root), Some(0));
    service
        .send(
            &conversation_of(&swarm, &swarm.a),
            &outgoing("parent", MessageKind::Hint, "h1"),
            None,
            NOW,
        )
        .unwrap();
    service
        .send(
            &conversation_of(&swarm, &swarm.b),
            &outgoing("parent", MessageKind::Hint, "h2"),
            None,
            NOW,
        )
        .unwrap();
    assert_eq!(service.unread(&root), Some(2));
    assert_eq!(service.unread("conversation-none"), None);
}

#[test]
fn filtered_wait_finds_results_and_people_beyond_the_first_page() {
    for from_person in [false, true] {
        let (service, swarm) = service_of(bound_swarm());
        for seq in 1..=51 {
            let selected = seq == 51;
            swarm.exec(
                "INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,authority,text,artifacts_json,idempotency_key,created_at_ms,outcome,result_source)
                 VALUES(?1,?2,?3,?4,'/root/a',?5,'/root','user',?6,'directive','hi','[]',?1,1,?7,?8)",
                rusqlite::params![
                    format!("msg_{seq}"), swarm.run_id, seq,
                    if selected && from_person { "user" } else { "agent" },
                    swarm.root.id,
                    if selected && !from_person { "result" } else { "hint" },
                    if selected && !from_person { Some("ok") } else { None },
                    if selected && !from_person { Some("reported") } else { None },
                ],
            );
        }
        let done = wait_as(
            &service,
            &swarm,
            &swarm.root,
            &WaitRequest {
                timeout_ms: Some(1_000),
                kinds: Some(vec![MessageKind::Result]),
            },
        );
        assert!(
            done.ready,
            "message 51 must end the filtered wait: {done:?}"
        );
        assert_eq!(
            done.reason,
            if from_person {
                WaitReason::UserInput
            } else {
                WaitReason::Message
            }
        );
        assert_eq!(done.unread, 51);
        assert_eq!(done.summary[0].id, "msg_51");
    }
}

#[test]
fn person_input_has_priority_even_beyond_a_page_of_matching_results() {
    let (service, swarm) = service_of(bound_swarm());
    for seq in 1..=51 {
        swarm.exec(
            "INSERT INTO orchestration_messages(message_id,run_id,run_seq,from_kind,from_path,to_worker_id,to_path,relation,kind,authority,text,artifacts_json,idempotency_key,created_at_ms,outcome,result_source)
             VALUES(?1,?2,?3,?4,'/root/a',?5,'/root','user',?6,'directive','hi','[]',?1,1,?7,?8)",
            rusqlite::params![format!("msg_{seq}"), swarm.run_id, seq,
                if seq == 51 { "user" } else { "agent" }, swarm.root.id,
                if seq == 51 { "hint" } else { "result" },
                if seq == 51 { None } else { Some("ok") },
                if seq == 51 { None } else { Some("reported") }],
        );
    }
    let done = wait_as(
        &service,
        &swarm,
        &swarm.root,
        &WaitRequest {
            timeout_ms: Some(1_000),
            kinds: Some(vec![MessageKind::Result]),
        },
    );
    assert_eq!(done.reason, WaitReason::UserInput);
    assert_eq!(done.unread, 51);
    assert_eq!(done.summary[0].id, "msg_51");
    assert_eq!(done.summary.len(), 12, "the summary remains bounded");
}
