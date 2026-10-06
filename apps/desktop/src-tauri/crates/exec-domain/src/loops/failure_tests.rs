use std::collections::HashSet;

use super::*;

fn facts() -> PauseFacts {
    PauseFacts {
        agent: Some("Codex".into()),
        error: Some("could not resolve host: github.com".into()),
        subject: Some("github.com".into()),
        count: Some(3),
    }
}

#[test]
fn every_code_has_one_name_that_parses_back() {
    let mut names = HashSet::new();
    for code in PauseCode::all() {
        assert!(
            names.insert(code.as_str()),
            "{} is listed twice",
            code.as_str()
        );
        assert_eq!(PauseCode::parse(code.as_str()), Some(code));
    }
    assert_eq!(names.len(), 30, "the taxonomy has thirty pausing causes");
    assert_eq!(
        PauseCode::parse("schedule_missed"),
        None,
        "a missed time pauses nothing"
    );
}

#[test]
fn every_code_tells_what_happened_the_actual_issue_and_what_next() {
    for code in PauseCode::all() {
        let copy = code.copy(&facts(), None);
        assert!(!copy.cause.is_empty() && !copy.happened.is_empty() && !copy.next.is_empty());
        assert!(!copy.issue.is_empty() && copy.issue.chars().count() <= SUMMARY_CHARS);
        assert!(
            !copy.issue.contains('{'),
            "{}: unfilled placeholder in {}",
            code.as_str(),
            copy.issue
        );
        assert!(
            copy.next.contains("Resume Run") || copy.next.contains("Run now"),
            "{}",
            code.as_str()
        );
        assert!(
            !copy.issue.contains('\u{2014}') && !copy.next.contains('\u{2014}'),
            "no em dash"
        );
    }
}

#[test]
fn a_cause_that_depends_on_an_observed_error_carries_it() {
    for code in [
        PauseCode::NetworkUnavailable,
        PauseCode::AgentError,
        PauseCode::ProviderRateLimited,
        PauseCode::WorkspaceUnavailable,
        PauseCode::Blocked,
    ] {
        let copy = code.copy(&facts(), None);
        assert!(
            copy.issue.contains("github.com"),
            "{}: {}",
            code.as_str(),
            copy.issue
        );
    }
}

#[test]
fn the_agent_name_the_count_and_the_subject_fill_their_lines() {
    assert!(PauseCode::AgentUnavailable
        .copy(&facts(), None)
        .issue
        .starts_with("Codex "));
    assert!(PauseCode::PlanNotDone
        .copy(&facts(), None)
        .issue
        .contains("3 plan items"));
    let limit = PauseFacts {
        subject: Some("2 hour".into()),
        ..PauseFacts::default()
    };
    assert_eq!(
        PauseCode::TimeLimit.copy(&limit, None).issue,
        "This pursuit used its whole 2 hour limit."
    );
    let quit = PauseFacts {
        subject: Some("quit".into()),
        ..PauseFacts::default()
    };
    assert!(PauseCode::ExecRestarted
        .copy(&quit, None)
        .issue
        .starts_with("Exec was quit while"));
}

#[test]
fn an_unclassified_error_is_shown_as_observed_and_never_guessed() {
    let odd = PauseFacts {
        error: Some("weird thing 0xBEEF".into()),
        ..PauseFacts::default()
    };
    assert_eq!(
        PauseCode::AgentError.copy(&odd, None).issue,
        "The agent failed: weird thing 0xBEEF."
    );
    let empty = PauseFacts::default();
    assert!(PauseCode::AgentError
        .copy(&empty, None)
        .issue
        .contains("no details were reported"));
}

#[test]
fn errors_are_sanitized_before_they_reach_the_words() {
    let secret = PauseFacts {
        error: Some(
            "fatal: https://me:ghp_secret@github.com/a/b denied for /Users/ada/code".into(),
        ),
        ..PauseFacts::default()
    };
    let copy = PauseCode::AgentError.copy(&secret, Some("/Users/ada"));
    assert!(!copy.issue.contains("ghp_secret") && !copy.issue.contains("me:"));
    assert!(copy.issue.contains("~/code"));
}

#[test]
fn only_a_network_or_work_tree_step_is_retried_and_only_questions_await_the_person() {
    let retried: Vec<_> = PauseCode::all()
        .filter(|code| code.retried_before_start())
        .collect();
    assert_eq!(
        retried,
        [
            PauseCode::NetworkUnavailable,
            PauseCode::WorkspaceUnavailable
        ]
    );
    let asking: Vec<_> = PauseCode::all()
        .filter(|code| code.copy(&facts(), None).awaiting_input)
        .collect();
    assert_eq!(
        asking,
        [PauseCode::AgentWaitingForPerson, PauseCode::Blocked]
    );
}

#[test]
fn the_notification_kind_follows_the_cause() {
    assert_eq!(
        PauseCode::TimeLimit.notification_kind(),
        "loops.run.time_limit"
    );
    assert_eq!(PauseCode::Blocked.notification_kind(), "loops.run.blocked");
    assert_eq!(
        PauseCode::AgentWaitingForPerson.notification_kind(),
        "loops.run.blocked"
    );
    assert_eq!(
        PauseCode::NetworkUnavailable.notification_kind(),
        "loops.run.failed"
    );
    assert!(PauseCode::TimeLimit.is_time_limit() && !PauseCode::RunLimit.is_time_limit());
}
