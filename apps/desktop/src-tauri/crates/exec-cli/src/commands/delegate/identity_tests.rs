use crate::commands::delegate::{parse, DelegateCommand};
use crate::identity::DelegatedIdentity;

fn command(args: &[&str]) -> Result<DelegateCommand, String> {
    parse(args.iter().map(|arg| (*arg).to_owned()))
}

fn worker_identity() -> DelegatedIdentity {
    DelegatedIdentity::from_values(
        Some("/tmp/execd.sock".into()),
        Some("capability".into()),
        Some("/tmp/run".into()),
        Some("run-1".into()),
        Some("worker-1".into()),
        Some("2".into()),
    )
    .expect("worker identity")
}

#[test]
fn report_without_worker_or_generation_resolves_the_delegated_identity() {
    let command = command(&["delegate", "report", "--summary", "complete"])
        .expect("report without identity flags parses");
    let payload = command
        .payload_with_identity(&worker_identity())
        .expect("delegated identity resolves the report");

    assert_eq!(
        payload,
        serde_json::json!({
            "worker_id": "worker-1",
            "generation": 2,
            "summary": "complete",
        })
    );
}

#[test]
fn literal_self_resolves_to_the_delegated_worker() {
    let command = command(&[
        "delegate",
        "report",
        "--worker",
        "self",
        "--summary",
        "complete",
    ])
    .expect("report with self parses");
    let payload = command
        .payload_with_identity(&worker_identity())
        .expect("delegated identity resolves self");

    assert_eq!(payload["worker_id"], "worker-1");
    assert_eq!(payload["generation"], 2);
}

#[test]
fn status_self_resolves_to_the_delegated_worker() {
    let command =
        command(&["delegate", "status", "--worker", "self"]).expect("status with self parses");
    let payload = command
        .payload_with_identity(&worker_identity())
        .expect("delegated identity resolves self");

    assert_eq!(payload["worker_id"], "worker-1");
}

#[test]
fn status_self_preserves_the_server_resolved_alias_without_a_file_identity() {
    let identity = DelegatedIdentity::from_values(
        Some("/tmp/execd.sock".into()),
        Some("capability".into()),
        None,
        None,
        None,
        None,
    )
    .expect("socket identity");
    let command =
        command(&["delegate", "status", "--worker", "self"]).expect("status with self parses");
    let payload = command
        .payload_with_identity(&identity)
        .expect("the daemon resolves socket-mode self");

    assert_eq!(payload["worker_id"], "self");
}

#[test]
fn list_without_thread_uses_the_actor_bound_thread() {
    assert_eq!(
        command(&["delegate", "list", "--since", "cursor-1"]),
        Ok(DelegateCommand::List {
            thread_id: None,
            since: Some("cursor-1".into()),
            limit: None,
        })
    );
}

#[test]
fn start_tolerates_a_legacy_thread_flag_without_forwarding_it() {
    let command = command(&[
        "delegate",
        "start",
        "--role",
        "reviewer",
        "--task",
        "inspect",
        "--thread",
        "thread-from-prompt",
    ])
    .expect("legacy thread flag is tolerated");

    assert_eq!(
        command.payload(),
        serde_json::json!({ "role_id": "reviewer", "task": "inspect" })
    );
}

#[test]
fn whoami_parses_without_a_delegate_prefix() {
    assert_eq!(command(&["whoami"]), Ok(DelegateCommand::Whoami));
}

#[test]
fn whoami_displays_the_delegated_identity_without_a_daemon_call() {
    let output = crate::client::execute(&worker_identity(), DelegateCommand::Whoami)
        .expect("whoami reads local identity");
    let identity: serde_json::Value = serde_json::from_str(&output).expect("identity JSON");

    assert_eq!(identity["worker_id"], "worker-1");
    assert_eq!(identity["generation"], 2);
    assert_eq!(identity["run_id"], "run-1");
    assert_eq!(identity["run_dir"], "/tmp/run");
    assert_eq!(identity["transport"], "file");
}

#[test]
fn unknown_flags_name_the_flag_and_legal_flags() {
    assert_eq!(
        command(&[
            "delegate", "start", "--role", "reviewer", "--task", "inspect", "--bad", "value",
        ]),
        Err("unknown flag '--bad'. Allowed flags: role, task, title, agent, idempotency-key, thread".into())
    );
}
