use super::classifier::strip_ansi;
use super::fixture::started_terminal_attempt;
use super::{classify, settlement_from_exit, Activity, ScreenTail, TerminalWatchdogOutcome};

use crate::harness_host::protocol::HarnessRuntimeEventType;

const NOW: i64 = 1_700_000_000_000;

#[test]
fn ansi_is_stripped_to_plain_text() {
    let raw = "\u{1b}[2K\u{1b}[31mhello\u{1b}[0m\r\nworld";
    assert_eq!(strip_ansi(raw), "hello\nworld");
}

#[test]
fn a_busy_indicator_is_read_as_working_even_with_other_noise() {
    let screen = "› do the thing\nrunning tests\nesc to interrupt";
    assert_eq!(classify("codex", screen), Some(Activity::Working));
}

#[test]
fn codex_idle_composer_is_the_only_thing_that_reports_idle() {
    let idle = "\u{203a} \n gpt-5-codex · ~/repo";
    assert_eq!(classify("codex", idle), Some(Activity::Idle));
    assert_eq!(
        classify("terminal:curated:codex", idle),
        Some(Activity::Idle)
    );
    // A pause with no marker is not idle.
    assert_eq!(classify("codex", "compiling..."), None);
}

#[test]
fn a_permission_prompt_is_waiting_input_for_any_agent() {
    let screen = "Do you want to proceed? (y/n)";
    assert_eq!(classify("codex", screen), Some(Activity::WaitingInput));
    assert_eq!(
        classify("some_other_cli", screen),
        Some(Activity::WaitingInput)
    );
}

#[test]
fn only_a_trailing_prompt_grammar_is_current() {
    assert_eq!(
        classify(
            "terminal:curated:codex",
            "› \n gpt-5-codex · ~/repo\ncompiling the next step"
        ),
        None
    );
    assert_eq!(
        classify("claude_code", "│ >\ncontinuing with the task"),
        None
    );
    assert_eq!(
        classify(
            "codex",
            "Do you want to proceed? (y/n)\ncontinuing with the task"
        ),
        None
    );
    assert_eq!(
        classify("codex", "Do you want to proceed?\n(y/n)"),
        Some(Activity::WaitingInput)
    );
}

#[test]
fn a_stale_input_prompt_does_not_pause_the_shared_idle_timeout() {
    let (store, worker_id, _) = started_terminal_attempt();
    let mut supervisor = super::Supervisor::with_started_at(
        store,
        worker_id,
        1,
        "terminal:curated:antigravity".into(),
        "thread-1".into(),
        NOW,
    );

    assert!(!supervisor
        .on_output(
            "Do you want to proceed? (y/n)\ncontinuing with the task",
            NOW
        )
        .expect("runtime output persists"));
    assert_eq!(
        supervisor.watchdog_at(NOW + 600_000),
        TerminalWatchdogOutcome::IdleTimeout
    );
}

#[test]
fn an_unknown_agent_never_gets_a_guessed_idle_state() {
    assert_eq!(classify("mystery_cli", "$ \nready"), None);
    assert_eq!(
        classify(
            "terminal:curated:antigravity",
            "\u{203a} \n gpt-5-codex \u{00b7} ~/repo"
        ),
        None
    );
}

#[test]
fn exit_code_maps_to_settlement_without_claiming_success_of_the_task() {
    assert_eq!(
        settlement_from_exit(Some(0)),
        ("stopped", Some("terminal_process_exited"))
    );
    assert_eq!(settlement_from_exit(Some(1)).0, "failed");
    assert_eq!(settlement_from_exit(None).0, "failed");
}

#[test]
fn a_clean_process_exit_is_an_aborted_terminal_not_task_success() {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let mut supervisor = super::Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        NOW,
    );

    assert_eq!(
        settlement_from_exit(Some(0)),
        ("stopped", Some("terminal_process_exited"))
    );
    supervisor.on_started(NOW).expect("runtime start persists");
    assert!(supervisor.on_exit(Some(0), NOW + 1));
    let scope = store
        .worker_scope(&user_id, &worker_id)
        .expect("worker scope")
        .expect("worker remains readable");
    assert_eq!(scope.attempt_state, "stopped");
    let run = store
        .thread_orchestration(&user_id, "thread-1", NOW + 1)
        .expect("orchestration read")
        .expect("terminal worker run");
    assert_eq!(
        run.workers[0].failure_code.as_deref(),
        Some("terminal_process_exited")
    );
    let events = store
        .terminal_runtime_events(&user_id, &worker_id, 1)
        .expect("runtime event read");
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].sequence, 1);
    assert_eq!(events[1].sequence, 2);
    assert_eq!(events[0].event.type_, HarnessRuntimeEventType::TurnStarted);
    assert_eq!(events[1].event.type_, HarnessRuntimeEventType::TurnAborted);
    assert_eq!(
        events[1].event.payload.code.as_deref(),
        Some("terminal_process_exited")
    );
    assert_eq!(events[0].event.turn_id, events[1].event.turn_id);
    assert!(!supervisor.on_exit(Some(1), NOW + 2));
}

#[test]
fn the_screen_tail_stays_bounded() {
    let mut tail = ScreenTail::default();
    for _ in 0..2000 {
        tail.push("0123456789\n");
    }
    assert!(tail.view().len() <= ScreenTail::MAX_BYTES);
}

#[test]
fn a_proven_prompt_return_settles_after_the_bounded_idle_window() {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let mut supervisor = super::Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:codex".into(),
        "thread-1".into(),
        NOW,
    );

    supervisor.on_started(NOW).expect("runtime start persists");
    assert!(supervisor
        .on_output("\u{203a} \n gpt-5-codex \u{00b7} ~/repo", NOW)
        .expect("runtime output persists"));
    assert_eq!(
        supervisor.watchdog_at(NOW + 4_999),
        TerminalWatchdogOutcome::Pending
    );
    assert_eq!(
        supervisor.watchdog_at(NOW + 5_000),
        TerminalWatchdogOutcome::PromptReturned
    );
    assert_eq!(
        store
            .worker_scope(&user_id, &worker_id)
            .expect("worker scope")
            .expect("settled worker remains readable")
            .attempt_state,
        "stopped"
    );
    let run = store
        .thread_orchestration(&user_id, "thread-1", NOW + 5_000)
        .expect("orchestration read")
        .expect("terminal worker run");
    assert_eq!(
        run.workers[0].failure_code.as_deref(),
        Some("terminal_prompt_returned")
    );
    let events = store
        .terminal_runtime_events(&user_id, &worker_id, 1)
        .expect("runtime event read");
    assert_eq!(events.len(), 3);
    assert_eq!(
        events
            .iter()
            .map(|event| event.sequence)
            .collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    assert_eq!(events[0].event.type_, HarnessRuntimeEventType::TurnStarted);
    assert_eq!(events[1].event.type_, HarnessRuntimeEventType::ContentDelta);
    assert_eq!(events[2].event.type_, HarnessRuntimeEventType::TurnAborted);
    assert_eq!(
        events[2].event.payload.code.as_deref(),
        Some("terminal_prompt_returned")
    );
    assert_eq!(events[0].event.turn_id, events[2].event.turn_id);
    assert!(!supervisor.on_exit(None, NOW + 6_000));
}

#[test]
fn an_unrecognised_terminal_agent_fails_closed_at_the_shared_idle_deadline() {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let mut supervisor = super::Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:antigravity".into(),
        "thread-1".into(),
        NOW,
    );

    supervisor.on_started(NOW).expect("runtime start persists");
    assert!(!supervisor
        .on_output("task output without a verified idle marker", NOW)
        .expect("runtime output persists"));
    assert_eq!(
        supervisor.watchdog_at(NOW + 599_999),
        TerminalWatchdogOutcome::Pending
    );
    assert_eq!(
        supervisor.watchdog_at(NOW + 600_000),
        TerminalWatchdogOutcome::IdleTimeout
    );
    let run = store
        .thread_orchestration(&user_id, "thread-1", NOW + 600_000)
        .expect("orchestration read")
        .expect("terminal worker run");
    assert_eq!(
        run.workers[0].failure_code.as_deref(),
        Some("terminal_idle_timeout")
    );
    assert!(!supervisor.on_exit(Some(0), NOW + 601_000));
}

#[test]
fn a_killed_terminal_pty_reaches_one_failed_terminal_state() {
    let (store, worker_id, user_id) = started_terminal_attempt();
    let mut supervisor = super::Supervisor::with_started_at(
        store.clone(),
        worker_id.clone(),
        1,
        "terminal:curated:antigravity".into(),
        "thread-1".into(),
        NOW,
    );

    supervisor.on_started(NOW).expect("runtime start persists");
    assert!(supervisor.on_exit(None, NOW + 1));
    assert!(!supervisor.on_exit(Some(0), NOW + 2));
    let run = store
        .thread_orchestration(&user_id, "thread-1", NOW + 2)
        .expect("orchestration read")
        .expect("terminal worker run");
    assert_eq!(
        run.workers[0].failure_code.as_deref(),
        Some("terminated_by_signal")
    );
}
