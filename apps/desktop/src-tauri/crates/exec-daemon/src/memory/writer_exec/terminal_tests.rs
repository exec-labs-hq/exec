//! The lesson writer end to end through a terminal agent, using fake agents:
//! real files on disk that the real launcher resolves and runs.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use exec_domain::store::Store;
use exec_domain::terminal_agents::TerminalAgentService;
use tempfile::TempDir;

use super::tests::{principal, seed_user, NoopControl};
use super::*;

const AGENT: &str = "terminal:curated:antigravity";
const NOTHING_REUSABLE: &str =
    r#"{"lesson":null,"evidence_event_ids":[],"decision":null,"reason":"nothing reusable"}"#;

struct Fixture {
    writer: WriterExecutor,
    agents: Arc<TerminalAgentService>,
    store: Arc<Store>,
    directory: TempDir,
}

fn fixture() -> Fixture {
    let directory = tempfile::tempdir().expect("temporary root");
    let store = Arc::new(Store::open_in_memory().expect("in-memory store"));
    seed_user(&store, "user-a");
    let runtime = Arc::new(HarnessHostRuntime::new(
        store.clone(),
        directory.path().join("artifacts"),
        None,
        "test".into(),
    ));
    let sessions = SessionAuthority::new();
    sessions.bind(
        "connection".into(),
        Some(principal("user-a")),
        1,
        Arc::new(NoopControl),
    );
    let agents = TerminalAgentService::new();
    let writer = WriterExecutor::new(runtime, sessions, directory.path())
        .with_terminal_agents(TerminalWriter::new(agents.clone(), store.clone()));
    Fixture {
        writer,
        agents,
        store,
        directory,
    }
}

impl Fixture {
    /// Installs a fake agent whose behaviour is the given shell body.
    fn install(&self, body: &str) -> PathBuf {
        let path = self.directory.path().join("fake-agent");
        std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        self.agents
            .set_curated_executable(&self.store, "user-a", AGENT, path.to_str())
            .expect("register fake agent");
        path
    }

    async fn write_with(&self, agent_id: &str) -> Result<DraftedLesson, WriterError> {
        self.writer
            .run(WriterRequest {
                job_id: "job".into(),
                story: serde_json::json!({
                    "scope_kind": "project", "scope_id": "p1", "events": [{ "id": "e1" }]
                }),
                similar: Vec::new(),
                route: vec![WriterCandidate {
                    harness_id: agent_id.into(),
                    model_id: None,
                    model_effort: None,
                }],
            })
            .await
    }

    async fn write(&self) -> Result<DraftedLesson, WriterError> {
        self.write_with(AGENT).await
    }
}

fn unavailable(reason: WriterUnavailable) -> Result<DraftedLesson, WriterError> {
    Err(WriterError::Unavailable(reason))
}

#[tokio::test]
async fn a_clean_answer_becomes_a_lesson_decision_and_runs_the_reviewed_command() {
    let fixture = fixture();
    let record = fixture.directory.path().join("argv");
    fixture.install(&format!(
        "printf '%s\\n' \"$1\" > '{}'\nprintf '%s' '{NOTHING_REUSABLE}'",
        record.display()
    ));

    let lesson = fixture.write().await.expect("an answer");

    assert!(lesson.lesson.is_none());
    assert_eq!(lesson.writer_harness_id, AGENT);
    // `agy -p <prompt>` is the reviewed one-shot form.
    assert_eq!(std::fs::read_to_string(record).unwrap().trim(), "-p");
}

#[tokio::test]
async fn color_codes_and_chatter_around_the_answer_are_ignored() {
    let fixture = fixture();
    fixture.install(&format!(
        "printf 'Thinking...\\n\\033[1;32m%s\\033[0m\\nDone.\\n' '{NOTHING_REUSABLE}'"
    ));

    assert!(fixture.write().await.is_ok());
}

#[tokio::test]
async fn an_unparseable_answer_is_sent_back_once_with_the_error() {
    let fixture = fixture();
    let count = fixture.directory.path().join("count");
    let prompts = fixture.directory.path().join("prompts");
    fixture.install(&format!(
        "echo \"$2\" >> '{prompts}'\n\
         if [ -f '{count}' ]; then printf '%s' '{NOTHING_REUSABLE}'; else touch '{count}'; echo 'sure, here you go'; fi",
        prompts = prompts.display(),
        count = count.display()
    ));

    assert!(fixture.write().await.is_ok(), "the second answer is used");

    let seen = std::fs::read_to_string(prompts).unwrap();
    assert_eq!(seen.matches("<story-json>").count(), 2, "two runs");
    assert!(seen.contains("Your previous answer was invalid"));
}

#[tokio::test]
async fn an_answer_that_stays_invalid_stops_after_the_repair() {
    let fixture = fixture();
    fixture.install("echo 'not json at all'");

    assert!(matches!(
        fixture.write().await,
        Err(WriterError::BadOutput(_))
    ));
}

#[tokio::test]
async fn real_agent_failures_are_reported_as_short_reasons() {
    let fixture = fixture();
    for (stderr, reason) in [
        (
            "No auth type is selected. Please configure an auth type",
            WriterUnavailable::SignedOut,
        ),
        (
            "Error: You have insufficient credits to make this request.",
            WriterUnavailable::NoCredits,
        ),
        ("something unexpected", WriterUnavailable::Failed),
    ] {
        fixture.install(&format!("echo '{stderr}' >&2\nexit 1"));
        assert_eq!(fixture.write().await, unavailable(reason), "{stderr}");
    }
}

#[tokio::test]
async fn a_clean_exit_with_no_answer_is_a_failure_not_a_bad_answer() {
    let fixture = fixture();
    fixture.install("exit 0");
    assert_eq!(
        fixture.write().await,
        unavailable(WriterUnavailable::Failed)
    );

    fixture.install("echo 'Please log in to continue' >&2\nexit 0");
    assert_eq!(
        fixture.write().await,
        unavailable(WriterUnavailable::SignedOut)
    );
}

#[tokio::test]
async fn the_agent_runs_with_no_input_and_in_a_private_empty_directory() {
    let fixture = fixture();
    let record = fixture.directory.path().join("environment");
    fixture.install(&format!(
        "{{ pwd; ls -A | wc -l; if read -r _line; then echo input; else echo no-input; fi; }} > '{record}'\n\
         printf '%s' '{NOTHING_REUSABLE}'",
        record = record.display()
    ));

    fixture.write().await.expect("an answer");

    let lines: Vec<String> = std::fs::read_to_string(record)
        .unwrap()
        .lines()
        .map(|line| line.trim().to_owned())
        .collect();
    assert!(lines[0].contains("writer-runs"), "{lines:?}");
    assert_eq!(lines[1], "0", "the directory starts empty");
    assert_eq!(lines[2], "no-input");
    assert!(
        !Path::new(&lines[0]).exists(),
        "the run directory is removed"
    );
}

#[tokio::test]
async fn an_agent_that_is_gone_switched_off_or_unreviewed_says_so() {
    let fixture = fixture();
    let path = fixture.install("echo ok");
    std::fs::remove_file(path).unwrap();
    assert_eq!(
        fixture.write().await,
        unavailable(WriterUnavailable::NotInstalled)
    );

    fixture.install("echo ok");
    fixture
        .agents
        .set_enabled(&fixture.store, "user-a", AGENT, false)
        .unwrap();
    assert_eq!(
        fixture.write().await,
        unavailable(WriterUnavailable::Disabled)
    );

    // No one-shot form is known, and a custom program is never given a prompt.
    for id in ["terminal:curated:prime_agent", "terminal:custom:abc"] {
        assert_eq!(
            fixture.write_with(id).await,
            unavailable(WriterUnavailable::Unsupported),
            "{id}"
        );
    }
}

#[tokio::test]
async fn a_terminal_route_without_terminal_support_is_unsupported() {
    let (writer, sessions, _directory) = super::tests::fixture();
    sessions.bind(
        "connection".into(),
        Some(principal("user-a")),
        1,
        Arc::new(NoopControl),
    );
    let result = writer
        .run(WriterRequest {
            job_id: "job".into(),
            story: serde_json::json!({ "scope_kind": "global", "events": [] }),
            similar: Vec::new(),
            route: vec![WriterCandidate {
                harness_id: AGENT.into(),
                model_id: None,
                model_effort: None,
            }],
        })
        .await;
    assert_eq!(result, unavailable(WriterUnavailable::Unsupported));
}

#[tokio::test]
async fn the_story_is_never_sent_once_the_account_has_changed() {
    let fixture = fixture();
    let marker = fixture.directory.path().join("ran");
    fixture.install(&format!(
        "touch '{}'\nprintf '%s' '{NOTHING_REUSABLE}'",
        marker.display()
    ));
    let terminal = fixture.writer.terminal.as_ref().unwrap();

    let result = terminal
        .answer("user-a", fixture.directory.path(), AGENT, "story", || false)
        .await;

    assert_eq!(result, Err(WriterUnavailable::AccountChanged));
    assert!(!marker.exists(), "the agent must not have been started");
}

/// Runs the real agents named in `LIVE_WRITER_AGENTS` (comma separated curated
/// ids, e.g. `antigravity,cursor`) against a realistic story and prints what
/// each did. Costs a model call per agent, so it never runs by default:
/// `LIVE_WRITER_AGENTS=antigravity cargo test -p exec-daemon live_ -- --ignored --nocapture`
#[tokio::test]
#[ignore = "runs real coding agents"]
async fn live_agents_write_a_lesson_from_a_real_story() {
    let Ok(ids) = std::env::var("LIVE_WRITER_AGENTS") else {
        return;
    };
    let fixture = fixture();
    let story = serde_json::json!({
        "scope_kind": "project", "scope_id": "p1",
        "events": [
            { "id": "e1", "role": "user", "text": "npm test fails with Cannot find module 'zod'." },
            { "id": "e2", "role": "agent", "text": "Ran `npm install zod`, then `npm test`: all 42 tests passed." }
        ]
    });
    for id in ids.split(',') {
        let agent = format!("terminal:curated:{id}");
        let result = fixture
            .writer
            .run(WriterRequest {
                job_id: "live".into(),
                story: story.clone(),
                similar: Vec::new(),
                route: vec![WriterCandidate {
                    harness_id: agent.clone(),
                    model_id: None,
                    model_effort: None,
                }],
            })
            .await;
        match &result {
            Ok(drafted) => println!(
                "LIVE {agent}: OK lesson={:?} evidence={:?}",
                drafted.lesson.as_ref().map(|lesson| &lesson.title),
                drafted.evidence_event_ids
            ),
            Err(error) => println!("LIVE {agent}: {error:?}"),
        }
        if matches!(result, Err(WriterError::BadOutput(_))) {
            // Show what the agent actually printed, to tell a prompt problem
            // from a parsing problem.
            let prompt = build_prompt(&story, None).unwrap();
            let raw = fixture
                .writer
                .terminal
                .as_ref()
                .unwrap()
                .answer("user-a", fixture.directory.path(), &agent, &prompt, || true)
                .await;
            println!("LIVE {agent} raw answer: {raw:?}");
        }
    }
}
