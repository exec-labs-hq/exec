//! Grammar and skill-contract tests for `execctl delegate`.
//!
//! Split from the parser so the command surface stays readable; the
//! coverage is unchanged.

mod grammar {
    use crate::commands::delegate::errors::{invalid_role_error, stable_error};
    use crate::commands::delegate::{parse, DelegateCommand};

    fn command(args: &[&str]) -> Result<DelegateCommand, String> {
        parse(args.iter().map(|arg| (*arg).to_owned()))
    }

    #[test]
    fn accepts_only_the_fixed_delegate_grammar() {
        assert_eq!(
            command(&["delegate", "status"]),
            Ok(DelegateCommand::Status {
                worker_id: None,
                acknowledged_entry_ids: vec![]
            })
        );
        assert_eq!(
            command(&["delegate", "stop-self"]),
            Ok(DelegateCommand::StopSelf)
        );
        assert_eq!(
            command(&["delegate", "start", "--role", "reviewer", "--task", "inspect"]),
            Ok(DelegateCommand::Start {
                role_id: "reviewer".into(),
                task: "inspect".into(),
                title: None,
                requested_agent_id: None,
                idempotency_key: None,
            })
        );
        assert_eq!(
            command(&["delegate", "message", "--worker", "child", "--text", "continue"]),
            Ok(DelegateCommand::Message {
                worker_id: "child".into(),
                text: "continue".into(),
                question_id: None,
                interrupt: false,
            })
        );
        assert_eq!(
            command(&[
                "delegate",
                "message",
                "--worker",
                "child",
                "--text",
                "stop, do Y instead",
                "--interrupt",
            ]),
            Ok(DelegateCommand::Message {
                worker_id: "child".into(),
                text: "stop, do Y instead".into(),
                question_id: None,
                interrupt: true,
            })
        );
        assert!(command(&[
            "delegate",
            "message",
            "--worker",
            "child",
            "--text",
            "x",
            "--interrupt",
            "--interrupt",
        ])
        .is_err());
        assert!(command(&["delegate", "report"]).is_err());
        assert!(
            command(&["delegate", "start", "--role", "r", "--role", "r", "--task", "t"]).is_err()
        );
    }

    #[test]
    fn emits_the_daemon_snake_case_request_shape() {
        assert_eq!(
            DelegateCommand::Start {
                role_id: "reviewer".into(),
                task: "inspect".into(),
                title: None,
                requested_agent_id: None,
                idempotency_key: None,
            }
            .payload(),
            serde_json::json!({ "role_id": "reviewer", "task": "inspect" }),
        );
        assert_eq!(
            DelegateCommand::Message {
                worker_id: "worker-1".into(),
                text: "continue".into(),
                question_id: None,
                interrupt: false,
            }
            .payload(),
            serde_json::json!({ "worker_id": "worker-1", "text": "continue" }),
        );
    }

    #[test]
    fn parses_catalog_with_optional_role() {
        assert_eq!(
            command(&["delegate", "catalog"]),
            Ok(DelegateCommand::Catalog {
                role_id: None,
                thread_id: None
            })
        );
        assert_eq!(
            command(&["delegate", "catalog", "--role", "reviewer"]),
            Ok(DelegateCommand::Catalog {
                role_id: Some("reviewer".into()),
                thread_id: None,
            })
        );
        assert_eq!(
            DelegateCommand::Catalog {
                role_id: None,
                thread_id: None
            }
            .operation(),
            "orchestration_delegation_catalog"
        );
        assert_eq!(
            DelegateCommand::Catalog {
                role_id: None,
                thread_id: None
            }
            .payload(),
            serde_json::json!({}),
        );
        assert_eq!(
            DelegateCommand::Catalog {
                role_id: Some("reviewer".into()),
                thread_id: None,
            }
            .payload(),
            serde_json::json!({ "role_id": "reviewer" }),
        );
        assert!(command(&["delegate", "catalog", "--role", "a", "--role", "b"]).is_err());
        assert!(command(&["delegate", "catalog", "--worker", "x"]).is_err());
    }

    #[test]
    fn keeps_bare_status_on_the_legacy_thread_operation() {
        assert_eq!(
            command(&["delegate", "status"]),
            Ok(DelegateCommand::Status {
                worker_id: None,
                acknowledged_entry_ids: vec![]
            })
        );
        assert_eq!(
            DelegateCommand::Status {
                worker_id: None,
                acknowledged_entry_ids: vec![]
            }
            .operation(),
            "orchestration_get_thread"
        );
        assert_eq!(
            DelegateCommand::Status {
                worker_id: None,
                acknowledged_entry_ids: vec![]
            }
            .payload(),
            serde_json::json!({}),
        );
        assert_eq!(
            command(&["delegate", "status", "--worker", "child-1"]),
            Ok(DelegateCommand::Status {
                worker_id: Some("child-1".into()),
                acknowledged_entry_ids: vec![],
            })
        );
        assert_eq!(
            DelegateCommand::Status {
                worker_id: Some("child-1".into()),
                acknowledged_entry_ids: vec![],
            }
            .operation(),
            "run_delegation_status"
        );
        assert_eq!(
            DelegateCommand::Status {
                worker_id: Some("child-1".into()),
                acknowledged_entry_ids: vec![],
            }
            .payload(),
            serde_json::json!({ "worker_id": "child-1", "acknowledged_entry_ids": [] }),
        );
        let entry_id = "e5ea7c9a-df7c-4b76-ae2d-1d8f02a94cc9";
        assert_eq!(
            command(&["delegate", "status", "--worker", "child-1", "--ack", entry_id]),
            Ok(DelegateCommand::Status {
                worker_id: Some("child-1".into()),
                acknowledged_entry_ids: vec![entry_id.into()],
            }),
        );
        assert!(command(&["delegate", "status", "--ack", entry_id]).is_err());
    }

    #[test]
    fn parses_stop_with_worker_id() {
        assert_eq!(
            command(&["delegate", "stop-self"]),
            Ok(DelegateCommand::StopSelf)
        );
        assert_eq!(
            DelegateCommand::StopSelf.operation(),
            "orchestration_stop_worker"
        );
        assert_eq!(DelegateCommand::StopSelf.payload(), serde_json::json!({}),);
        assert_eq!(
            command(&["delegate", "stop", "--worker", "child-1"]),
            Ok(DelegateCommand::Stop {
                worker_id: "child-1".into()
            })
        );
        assert_eq!(
            DelegateCommand::Stop {
                worker_id: "child-1".into()
            }
            .operation(),
            "orchestration_stop_worker"
        );
        assert_eq!(
            DelegateCommand::Stop {
                worker_id: "child-1".into()
            }
            .payload(),
            serde_json::json!({ "worker_id": "child-1" }),
        );
        assert!(command(&["delegate", "stop"]).is_err());
        assert!(command(&["delegate", "stop-self", "--worker", "x"]).is_err());
    }

    #[test]
    fn parses_start_with_optional_flags() {
        assert_eq!(
            DelegateCommand::Start {
                role_id: "r".into(),
                task: "t".into(),
                title: None,
                requested_agent_id: None,
                idempotency_key: None,
            }
            .operation(),
            "orchestration_start_delegated_worker"
        );
        assert_eq!(
            command(&[
                "delegate",
                "start",
                "--role",
                "reviewer",
                "--task",
                "inspect",
                "--title",
                "Review",
                "--agent",
                "pi",
                "--idempotency-key",
                "key-1",
            ]),
            Ok(DelegateCommand::Start {
                role_id: "reviewer".into(),
                task: "inspect".into(),
                title: Some("Review".into()),
                requested_agent_id: Some("pi".into()),
                idempotency_key: Some("key-1".into()),
            })
        );
        assert_eq!(
            DelegateCommand::Start {
                role_id: "reviewer".into(),
                task: "inspect".into(),
                title: Some("Review".into()),
                requested_agent_id: Some("pi".into()),
                idempotency_key: Some("key-1".into()),
            }
            .payload(),
            serde_json::json!({
                "role_id": "reviewer",
                "task": "inspect",
                "title": "Review",
                "requested_agent_id": "pi",
                "idempotency_key": "key-1",
            }),
        );
        assert!(command(&["delegate", "start", "--role", "r"]).is_err());
        assert!(
            command(&["delegate", "start", "--role", "r", "--task", "t", "--bogus", "x"]).is_err()
        );
    }

    #[test]
    fn parses_report_and_ask() {
        assert_eq!(
            command(&[
                "delegate",
                "report",
                "--worker",
                "child-1",
                "--generation",
                "3",
                "--summary",
                "done",
            ]),
            Ok(DelegateCommand::Report {
                worker_id: Some("child-1".into()),
                generation: Some(3),
                summary: "done".into(),
                artifact: None,
                request_id: None,
                kind: None,
            })
        );
        assert_eq!(
            command(&[
                "delegate",
                "report",
                "--worker",
                "child-1",
                "--generation",
                "3",
                "--summary",
                "done",
                "--artifact",
                "file:patch",
            ]),
            Ok(DelegateCommand::Report {
                worker_id: Some("child-1".into()),
                generation: Some(3),
                summary: "done".into(),
                artifact: Some("file:patch".into()),
                request_id: None,
                kind: None,
            })
        );
        assert_eq!(
            DelegateCommand::Report {
                worker_id: Some("child-1".into()),
                generation: Some(3),
                summary: "done".into(),
                artifact: None,
                request_id: None,
                kind: None,
            }
            .operation(),
            "orchestration_report_worker"
        );
        assert_eq!(
            command(&[
                "delegate",
                "ask",
                "--worker",
                "child-1",
                "--generation",
                "2",
                "--question",
                "which approach?",
            ]),
            Ok(DelegateCommand::Ask {
                worker_id: Some("child-1".into()),
                generation: Some(2),
                question: "which approach?".into(),
                request_id: None,
            })
        );
        assert_eq!(
            DelegateCommand::Ask {
                worker_id: Some("child-1".into()),
                generation: Some(2),
                question: "q".into(),
                request_id: None,
            }
            .operation(),
            "orchestration_ask_parent"
        );
        assert_eq!(
            DelegateCommand::Ask {
                worker_id: Some("child-1".into()),
                generation: Some(2),
                question: "q".into(),
                request_id: None,
            }
            .payload(),
            serde_json::json!({
                "worker_id": "child-1",
                "generation": 2,
                "question": "q",
            }),
        );
        assert!(command(&["delegate", "report", "--worker", "w"]).is_err());
        assert!(command(&[
            "delegate",
            "report",
            "--worker",
            "w",
            "--generation",
            "nan",
            "--summary",
            "s",
        ])
        .is_err());
        assert!(command(&["delegate", "ask", "--worker", "w", "--generation", "1"]).is_err());
    }

    #[test]
    fn preserves_report_and_question_idempotency_fields() {
        assert_eq!(
            command(&[
                "delegate",
                "report",
                "--worker",
                "child-1",
                "--generation",
                "3",
                "--summary",
                "done",
                "--request-id",
                "report-1",
                "--kind",
                "final",
            ]),
            Ok(DelegateCommand::Report {
                worker_id: Some("child-1".into()),
                generation: Some(3),
                summary: "done".into(),
                artifact: None,
                request_id: Some("report-1".into()),
                kind: Some("final".into()),
            })
        );
        assert_eq!(
            DelegateCommand::Message {
                worker_id: "child-1".into(),
                text: "yes".into(),
                question_id: Some("question-1".into()),
                interrupt: false,
            }
            .payload(),
            serde_json::json!({
                "worker_id": "child-1",
                "text": "yes",
                "question_id": "question-1",
            }),
        );
        assert_eq!(
            DelegateCommand::Message {
                worker_id: "child-1".into(),
                text: "stop, do Y instead".into(),
                question_id: None,
                interrupt: true,
            }
            .payload(),
            serde_json::json!({
                "worker_id": "child-1",
                "text": "stop, do Y instead",
                "interrupt": true,
            }),
        );
    }

    #[test]
    fn formats_stable_errors() {
        assert_eq!(
            stable_error("agent_disabled", "agent pi is disabled"),
            "error[agent_disabled]: agent pi is disabled"
        );
        assert_eq!(
            stable_error("worker_limit_reached", "too many workers"),
            "error[worker_limit_reached]: too many workers"
        );
        let invalid = invalid_role_error(&["builtin_reviewer", "builtin_planner"]);
        assert_eq!(
            invalid,
            "error[invalid_role]: unknown role (valid: builtin_reviewer, builtin_planner)"
        );
        assert!(invalid.starts_with("error[invalid_role]: "));
        assert!(invalid.contains("builtin_reviewer"));
    }

    #[test]
    fn usage_lists_every_subcommand() {
        let message = crate::commands::delegate::usage();
        for subcommand in [
            "catalog",
            "list",
            "status",
            "stop-self",
            "stop",
            "start",
            "report",
            "ask",
            "message",
        ] {
            assert!(message.contains(subcommand), "usage missing {subcommand}");
        }
        assert!(!message.contains(&["terminal", "error"].join(" ")));
    }
}

/// The published skills are the only instructions a delegated agent reads.
///
/// They document exact `execctl delegate ...` invocations, so they are part of
/// the CLI contract rather than prose beside it. A renamed flag that nobody
/// updates in the skill produces an agent confidently running a command that
/// cannot parse, and the failure surfaces as "the orchestrator is broken"
/// rather than as a rename. Parsing every documented line here turns that into
/// a build failure.
mod skill_contract {
    use crate::commands::delegate::parse;

    /// A stand-in for a documented placeholder.
    ///
    /// Some flags validate their argument's shape, so a single generic value
    /// would fail for reasons that have nothing to do with the grammar. The
    /// substitution therefore matches the placeholder's meaning.
    fn placeholder_for(token: &str) -> String {
        if token.contains("entry-id") {
            "e5ea7c9a-df7c-4b76-ae2d-1d8f02a94cc9".to_owned()
        } else if token.contains('n') && token.len() <= 3 {
            // `<n>`: a numeric argument such as --generation.
            "1".to_owned()
        } else {
            "placeholder".to_owned()
        }
    }

    /// Extract the `delegate ...` invocations from a skill body.
    ///
    /// Placeholders (`<role>`, `<id>`) are substituted with literals so the
    /// grammar is exercised, not the example text.
    fn documented_commands(body: &str) -> Vec<Vec<String>> {
        let mut found = Vec::new();
        for raw in body.lines() {
            let line = raw.trim().trim_start_matches('`');
            let Some(start) = line.find("execctl delegate ") else {
                continue;
            };
            // Inline usage is wrapped in backticks with prose after it, so the
            // invocation ends at the closing backtick when there is one.
            let tail = &line[start + "execctl ".len()..];
            let command = match tail.find('`') {
                Some(end) => &tail[..end],
                None => tail,
            }
            .trim_end_matches(&['`', '.', ',', ';'][..])
            .trim();
            let mut argv: Vec<String> = Vec::new();
            for token in command.split_whitespace() {
                // Stop at an optional-argument marker: those are alternatives,
                // not part of a single concrete invocation.
                if token.starts_with('[') {
                    break;
                }
                argv.push(if token.starts_with('<') && token.ends_with('>') {
                    placeholder_for(token)
                } else {
                    token.to_owned()
                });
            }
            if argv.len() >= 2 {
                found.push(argv);
            }
        }
        found
    }

    #[test]
    fn every_command_the_skills_document_actually_parses() {
        let mut checked = 0;
        for name in ["exec-orchestrator", "exec-worker"] {
            let files = exec_domain::orchestration::skills::skill_files(name)
                .unwrap_or_else(|| panic!("{name} skill must exist"));
            for file in files {
                for argv in documented_commands(file.contents) {
                    let rendered = argv.join(" ");
                    assert!(
                        parse(argv.clone().into_iter()).is_ok(),
                        "{name}/{} documents a command execctl cannot parse: {rendered}",
                        file.path,
                    );
                    checked += 1;
                }
            }
        }
        assert!(
            checked >= 8,
            "expected the skills to document the delegate surface, found {checked}"
        );
    }

    #[test]
    fn the_orchestrator_skill_teaches_the_reads_that_keep_a_long_run_cheap() {
        let body = exec_domain::orchestration::skills::skill_body("exec-orchestrator")
            .expect("orchestrator skill");
        // Without the cursor the orchestrator re-reads every worker forever,
        // and without capacity it delegates blind into a full run.
        assert!(body.contains("--since"), "delta reads must be taught");
        assert!(body.contains("cursor"), "cursor reuse must be taught");
        assert!(body.contains("capacity"), "capacity must be taught");
        assert!(body.contains("pendingMail"), "mail triage must be taught");
        // Stopping overrunning work is the behaviour that frees slots.
        assert!(body.contains("delegate stop --worker"));
        assert!(body.contains("quiet"));
    }

    #[test]
    fn the_worker_skill_teaches_reporting_and_long_task_behaviour() {
        let body =
            exec_domain::orchestration::skills::skill_body("exec-worker").expect("worker skill");
        // A worker that never reports is invisible: the parent is not running.
        assert!(body.contains("delegate report"));
        assert!(body.contains("delegate ask"));
        assert!(body.contains("generation from the execution context automatically"));
        assert!(!body.contains("--generation"));
        assert!(body.contains("quiet"));
    }
}
