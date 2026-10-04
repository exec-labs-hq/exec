use std::fs;

use super::{drain_outbox, process_request};
#[path = "tests/test_support.rs"]
mod test_support;

#[test]
fn drain_outbox_honours_a_small_budget_and_resumes_on_the_next_pass() {
    let fixture = fixture();
    for index in 0..5 {
        let id = format!("budget-{index}");
        let body = signed_report(
            &fixture.primary_capability,
            &fixture.primary,
            fixture.primary.generation,
            &id,
        );
        write_request(&fixture.primary_directory, &id, &body);
    }
    let outbox = fixture.primary_directory.join("outbox");

    // A budget of two processes only two files; the rest stay for later.
    let processed = drain_outbox(
        &fixture.daemon.services,
        &fixture.primary,
        &fixture.primary_directory,
        2,
    );
    assert_eq!(processed, 2);
    assert_eq!(fs::read_dir(&outbox).unwrap().count(), 3);

    // The next pass with room clears the remainder; nothing was lost.
    let processed = drain_outbox(
        &fixture.daemon.services,
        &fixture.primary,
        &fixture.primary_directory,
        16,
    );
    assert_eq!(processed, 3);
    assert_eq!(fs::read_dir(&outbox).unwrap().count(), 0);
}
#[path = "tests/stress.rs"]
mod stress;

use test_support::{fixture, report_count, signed_report, write_request};

#[test]
fn a_signed_request_in_another_workers_outbox_has_no_effect() {
    let fixture = fixture();
    let request_id = "wrong-outbox";
    let body = signed_report(
        &fixture.primary_capability,
        &fixture.primary,
        fixture.primary.generation,
        request_id,
    );
    let path = write_request(&fixture.secondary_directory, request_id, &body);

    process_request(
        &fixture.daemon.services,
        &fixture.secondary,
        &fixture.secondary_directory,
        request_id,
        &path,
    )
    .expect("wrong-outbox file is discarded");

    assert!(!path.exists());
    assert!(!fixture
        .secondary_directory
        .join("inbox")
        .join(format!("{request_id}.json"))
        .exists());
    assert_eq!(report_count(&fixture.daemon, &fixture.primary), 0);
    assert!(fixture
        .daemon
        .services
        .store
        .processed_file_request(
            &fixture.primary.run_id,
            &fixture.primary.worker_id,
            request_id
        )
        .expect("receipt read")
        .is_none());
}

#[test]
fn a_forged_signature_file_is_discarded_before_receipting_or_dispatch() {
    let fixture = fixture();
    let request_id = "forged-signature";
    let body = signed_report(
        &fixture.primary_capability,
        &fixture.primary,
        fixture.primary.generation,
        request_id,
    );
    let mut forged: serde_json::Value = serde_json::from_slice(&body).expect("decode request");
    forged["args"]["summary"] = serde_json::json!("This payload was changed after signing.");
    let path = write_request(
        &fixture.primary_directory,
        request_id,
        &serde_json::to_vec(&forged).expect("encode forged request"),
    );

    process_request(
        &fixture.daemon.services,
        &fixture.primary,
        &fixture.primary_directory,
        request_id,
        &path,
    )
    .expect("forged file is discarded");

    assert!(!path.exists());
    assert_eq!(report_count(&fixture.daemon, &fixture.primary), 0);
    assert!(fixture
        .daemon
        .services
        .store
        .processed_file_request(
            &fixture.primary.run_id,
            &fixture.primary.worker_id,
            request_id
        )
        .expect("receipt read")
        .is_none());
}

#[test]
fn a_stale_generation_file_is_discarded_before_receipting_or_dispatch() {
    let fixture = fixture();
    let request_id = "stale-generation";
    let stale_generation = fixture.primary.generation + 1;
    let body = signed_report(
        &fixture.primary_capability,
        &fixture.primary,
        stale_generation,
        request_id,
    );
    let path = write_request(&fixture.primary_directory, request_id, &body);

    process_request(
        &fixture.daemon.services,
        &fixture.primary,
        &fixture.primary_directory,
        request_id,
        &path,
    )
    .expect("stale file is discarded");

    assert!(!path.exists());
    assert_eq!(report_count(&fixture.daemon, &fixture.primary), 0);
    assert!(fixture
        .daemon
        .services
        .store
        .processed_file_request(
            &fixture.primary.run_id,
            &fixture.primary.worker_id,
            request_id
        )
        .expect("receipt read")
        .is_none());
}

#[test]
fn a_replayed_file_returns_the_first_reply_without_a_second_dispatch() {
    let fixture = fixture();
    let request_id = "replayed-report";
    let body = signed_report(
        &fixture.primary_capability,
        &fixture.primary,
        fixture.primary.generation,
        request_id,
    );
    let first_path = write_request(&fixture.primary_directory, request_id, &body);

    process_request(
        &fixture.daemon.services,
        &fixture.primary,
        &fixture.primary_directory,
        request_id,
        &first_path,
    )
    .expect("first request succeeds");
    let reply_path = fixture
        .primary_directory
        .join("inbox")
        .join(format!("{request_id}.json"));
    let first_reply = fs::read_to_string(&reply_path).expect("first reply");
    assert_eq!(report_count(&fixture.daemon, &fixture.primary), 1);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&first_reply).expect("decode first reply")
            ["result"]["disposition"],
        "created"
    );

    let replay_path = write_request(&fixture.primary_directory, request_id, &body);
    process_request(
        &fixture.daemon.services,
        &fixture.primary,
        &fixture.primary_directory,
        request_id,
        &replay_path,
    )
    .expect("replay is answered from receipt");

    assert!(!replay_path.exists());
    assert_eq!(
        fs::read_to_string(reply_path).expect("replay reply"),
        first_reply
    );
    assert_eq!(report_count(&fixture.daemon, &fixture.primary), 1);
}

#[test]
fn fixture_removes_temporary_root_after_return_and_panic() {
    let first_fixture = fixture();
    let root = first_fixture.daemon.services.private_roots.root.clone();
    assert!(root.exists());
    drop(first_fixture);
    assert!(!root.exists(), "fixture root remains after normal return");

    let mut panic_root = None;
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let fixture = fixture();
        panic_root = Some(fixture.daemon.services.private_roots.root.clone());
        panic!("intentional fixture failure");
    }));
    assert!(outcome.is_err());
    assert!(
        !panic_root.expect("panic fixture root").exists(),
        "fixture root remains after panic"
    );
}
