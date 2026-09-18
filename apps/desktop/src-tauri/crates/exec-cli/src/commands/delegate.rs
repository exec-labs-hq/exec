#[derive(Debug, Eq, PartialEq)]
pub enum DelegateCommand {
    Catalog { role_id: Option<String> },
    Status {
        worker_id: Option<String>,
        acknowledged_entry_ids: Vec<String>,
    },
    StopSelf,
    Stop { worker_id: String },
    Start {
        role_id: String,
        task: String,
        title: Option<String>,
        requested_agent_id: Option<String>,
        idempotency_key: Option<String>,
    },
    Report {
        worker_id: String,
        generation: i64,
        summary: String,
        artifact: Option<String>,
    },
    Ask {
        worker_id: String,
        generation: i64,
        question: String,
    },
    Message { worker_id: String, text: String },
}

impl DelegateCommand {
    pub fn operation(&self) -> &'static str {
        match self {
            Self::Catalog { .. } => "orchestration_delegation_catalog",
            Self::Status { worker_id: None, .. } => "orchestration_get_thread",
            Self::Status { worker_id: Some(_), .. } => "orchestration_get_delegation_status",
            Self::StopSelf => "orchestration_stop_worker",
            Self::Stop { .. } => "orchestration_stop_worker",
            Self::Start { .. } => "orchestration_start_delegated_worker",
            Self::Report { .. } => "orchestration_report_worker",
            Self::Ask { .. } => "orchestration_ask_parent",
            Self::Message { .. } => "orchestration_send_worker_message",
        }
    }

    pub fn payload(&self) -> serde_json::Value {
        match self {
            Self::Catalog { role_id } => match role_id {
                Some(role_id) => serde_json::json!({ "role_id": role_id }),
                None => serde_json::json!({}),
            },
            Self::Status { worker_id, acknowledged_entry_ids } => match worker_id {
                Some(worker_id) => serde_json::json!({
                    "worker_id": worker_id,
                    "acknowledged_entry_ids": acknowledged_entry_ids,
                }),
                None => serde_json::json!({}),
            },
            Self::StopSelf => serde_json::json!({}),
            Self::Stop { worker_id } => serde_json::json!({ "worker_id": worker_id }),
            Self::Start {
                role_id,
                task,
                title,
                requested_agent_id,
                idempotency_key,
            } => {
                let mut payload =
                    serde_json::json!({ "role_id": role_id, "task": task });
                if let Some(title) = title {
                    payload["title"] = serde_json::Value::String(title.clone());
                }
                if let Some(agent) = requested_agent_id {
                    payload["requested_agent_id"] = serde_json::Value::String(agent.clone());
                }
                if let Some(key) = idempotency_key {
                    payload["idempotency_key"] = serde_json::Value::String(key.clone());
                }
                payload
            }
            Self::Report {
                worker_id,
                generation,
                summary,
                artifact,
            } => {
                let mut payload = serde_json::json!({
                    "worker_id": worker_id,
                    "generation": generation,
                    "summary": summary,
                });
                if let Some(artifact) = artifact {
                    payload["artifact"] = serde_json::Value::String(artifact.clone());
                }
                payload
            }
            Self::Ask {
                worker_id,
                generation,
                question,
            } => serde_json::json!({
                "worker_id": worker_id,
                "generation": generation,
                "question": question,
            }),
            Self::Message { worker_id, text } => {
                serde_json::json!({ "worker_id": worker_id, "text": text })
            }
        }
    }
}

/// Stable machine-readable error prefix for delegated worker failures.
///
/// Known codes: `invalid_role`, `agent_disabled`, `agent_not_ready`,
/// `worker_limit_reached`, `plan_decision_required`.
///
/// T2 CLI contract: constructed here so execctl and the daemon format
/// identical codes. No caller in this binary formats them yet; the daemon
/// (T3) and the unit tests below are the consumers.
#[allow(dead_code)]
pub fn stable_error(code: &str, message: &str) -> String {
    format!("error[{code}]: {message}")
}

/// Stable error for an unknown delegation role, listing the valid role IDs.
#[allow(dead_code)]
pub fn invalid_role_error(valid: &[&str]) -> String {
    if valid.is_empty() {
        stable_error("invalid_role", "unknown role")
    } else {
        stable_error(
            "invalid_role",
            &format!("unknown role (valid: {})", valid.join(", ")),
        )
    }
}

pub fn parse(mut args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let head = args.next();
    let subcommand = args.next();
    match (head.as_deref(), subcommand.as_deref()) {
        (Some("delegate"), Some("catalog")) => parse_catalog(args),
        (Some("delegate"), Some("status")) => parse_status(args),
        (Some("delegate"), Some("stop-self")) => {
            reject_remaining(args)?;
            Ok(DelegateCommand::StopSelf)
        }
        (Some("delegate"), Some("stop")) => parse_stop(args),
        (Some("delegate"), Some("start")) => parse_start(args),
        (Some("delegate"), Some("report")) => parse_report(args),
        (Some("delegate"), Some("ask")) => parse_ask(args),
        (Some("delegate"), Some("message")) => parse_message(args),
        _ => Err(usage()),
    }
}

fn reject_remaining(mut args: impl Iterator<Item = String>) -> Result<(), String> {
    if args.next().is_none() {
        Ok(())
    } else {
        Err(usage())
    }
}

fn collect_flags(
    mut args: impl Iterator<Item = String>,
    allowed: &[&str],
) -> Result<std::collections::BTreeMap<String, String>, String> {
    let mut values: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
    while let Some(flag) = args.next() {
        let key = flag.strip_prefix("--").ok_or_else(usage)?;
        if !allowed.contains(&key) {
            return Err(usage());
        }
        let value = args
            .next()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(usage)?;
        if values.insert(key.to_owned(), value).is_some() {
            return Err(usage());
        }
    }
    Ok(values)
}

fn required_flag(
    values: &mut std::collections::BTreeMap<String, String>,
    key: &str,
) -> Result<String, String> {
    values.remove(key).ok_or_else(usage)
}

fn optional_flag(
    values: &mut std::collections::BTreeMap<String, String>,
    key: &str,
) -> Option<String> {
    values.remove(key)
}

fn parse_generation(raw: &str) -> Result<i64, String> {
    raw.trim().parse::<i64>().map_err(|_| usage())
}

fn parse_catalog(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["role"])?;
    let role_id = optional_flag(&mut values, "role");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Catalog { role_id })
}

fn parse_status(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["worker", "ack"])?;
    let worker_id = optional_flag(&mut values, "worker");
    let acknowledged_entry_ids = optional_flag(&mut values, "ack")
        .map(|value| parse_entry_ids(&value))
        .transpose()?
        .unwrap_or_default();
    if worker_id.is_none() && !acknowledged_entry_ids.is_empty() {
        return Err(usage());
    }
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Status { worker_id, acknowledged_entry_ids })
}

fn parse_entry_ids(value: &str) -> Result<Vec<String>, String> {
    let mut ids = std::collections::BTreeSet::new();
    for entry_id in value.split(',') {
        if uuid::Uuid::parse_str(entry_id).is_err() || !ids.insert(entry_id.to_owned()) {
            return Err(usage());
        }
    }
    if ids.is_empty() || ids.len() > 100 {
        return Err(usage());
    }
    Ok(ids.into_iter().collect())
}

fn parse_stop(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["worker"])?;
    let worker_id = required_flag(&mut values, "worker")?;
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Stop { worker_id })
}

fn parse_start(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(
        args,
        &["role", "task", "title", "agent", "idempotency-key"],
    )?;
    let role_id = required_flag(&mut values, "role")?;
    let task = required_flag(&mut values, "task")?;
    let title = optional_flag(&mut values, "title");
    let requested_agent_id = optional_flag(&mut values, "agent");
    let idempotency_key = optional_flag(&mut values, "idempotency-key");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Start {
        role_id,
        task,
        title,
        requested_agent_id,
        idempotency_key,
    })
}

fn parse_report(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["worker", "generation", "summary", "artifact"])?;
    let worker_id = required_flag(&mut values, "worker")?;
    let generation = parse_generation(&required_flag(&mut values, "generation")?)?;
    let summary = required_flag(&mut values, "summary")?;
    let artifact = optional_flag(&mut values, "artifact");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Report {
        worker_id,
        generation,
        summary,
        artifact,
    })
}

fn parse_ask(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["worker", "generation", "question"])?;
    let worker_id = required_flag(&mut values, "worker")?;
    let generation = parse_generation(&required_flag(&mut values, "generation")?)?;
    let question = required_flag(&mut values, "question")?;
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Ask {
        worker_id,
        generation,
        question,
    })
}

fn parse_message(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["worker", "text"])?;
    let worker_id = required_flag(&mut values, "worker")?;
    let text = required_flag(&mut values, "text")?;
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Message { worker_id, text })
}

fn usage() -> String {
    "usage: execctl delegate <catalog [--role <role>]|status [--worker <id> [--ack <entry-id,...>]]|stop-self|stop --worker <id>|start --role <role> --task <task> [--title <title>] [--agent <agent>] [--idempotency-key <key>]|report --worker <id> --generation <n> --summary <text> [--artifact <ref>]|ask --worker <id> --generation <n> --question <text>|message --worker <id> --text <text>>".to_owned()
}

#[cfg(test)]
mod tests {
    use super::{invalid_role_error, parse, stable_error, DelegateCommand};

    fn command(args: &[&str]) -> Result<DelegateCommand, String> {
        parse(args.iter().map(|arg| (*arg).to_owned()))
    }

    #[test]
    fn accepts_only_the_fixed_delegate_grammar() {
        assert_eq!(
            command(&["delegate", "status"]),
            Ok(DelegateCommand::Status { worker_id: None, acknowledged_entry_ids: vec![] })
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
                text: "continue".into()
            })
        );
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
            }
            .payload(),
            serde_json::json!({ "worker_id": "worker-1", "text": "continue" }),
        );
    }

    #[test]
    fn parses_catalog_with_optional_role() {
        assert_eq!(
            command(&["delegate", "catalog"]),
            Ok(DelegateCommand::Catalog { role_id: None })
        );
        assert_eq!(
            command(&["delegate", "catalog", "--role", "reviewer"]),
            Ok(DelegateCommand::Catalog {
                role_id: Some("reviewer".into())
            })
        );
        assert_eq!(
            DelegateCommand::Catalog { role_id: None }.operation(),
            "orchestration_delegation_catalog"
        );
        assert_eq!(
            DelegateCommand::Catalog { role_id: None }.payload(),
            serde_json::json!({}),
        );
        assert_eq!(
            DelegateCommand::Catalog {
                role_id: Some("reviewer".into())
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
            Ok(DelegateCommand::Status { worker_id: None, acknowledged_entry_ids: vec![] })
        );
        assert_eq!(
            DelegateCommand::Status { worker_id: None, acknowledged_entry_ids: vec![] }.operation(),
            "orchestration_get_thread"
        );
        assert_eq!(
            DelegateCommand::Status { worker_id: None, acknowledged_entry_ids: vec![] }.payload(),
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
            "orchestration_get_delegation_status"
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
        assert_eq!(
            DelegateCommand::StopSelf.payload(),
            serde_json::json!({}),
        );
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
        assert!(command(&["delegate", "start", "--role", "r", "--task", "t", "--bogus", "x"]).is_err());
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
                worker_id: "child-1".into(),
                generation: 3,
                summary: "done".into(),
                artifact: None,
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
                worker_id: "child-1".into(),
                generation: 3,
                summary: "done".into(),
                artifact: Some("file:patch".into()),
            })
        );
        assert_eq!(
            DelegateCommand::Report {
                worker_id: "child-1".into(),
                generation: 3,
                summary: "done".into(),
                artifact: None,
            }
            .operation(),
            "orchestration_report_worker"
        );
        assert_eq!(
            command(&[
                "delegate", "ask", "--worker", "child-1", "--generation", "2", "--question",
                "which approach?",
            ]),
            Ok(DelegateCommand::Ask {
                worker_id: "child-1".into(),
                generation: 2,
                question: "which approach?".into(),
            })
        );
        assert_eq!(
            DelegateCommand::Ask {
                worker_id: "child-1".into(),
                generation: 2,
                question: "q".into(),
            }
            .operation(),
            "orchestration_ask_parent"
        );
        assert_eq!(
            DelegateCommand::Ask {
                worker_id: "child-1".into(),
                generation: 2,
                question: "q".into(),
            }
            .payload(),
            serde_json::json!({
                "worker_id": "child-1",
                "generation": 2,
                "question": "q",
            }),
        );
        assert!(command(&["delegate", "report", "--worker", "w"]).is_err());
        assert!(
            command(&[
                "delegate", "report", "--worker", "w", "--generation", "nan", "--summary", "s",
            ])
            .is_err()
        );
        assert!(command(&["delegate", "ask", "--worker", "w", "--generation", "1"]).is_err());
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
        let message = super::usage();
        for subcommand in [
            "catalog", "status", "stop-self", "stop", "start", "report", "ask", "message",
        ] {
            assert!(message.contains(subcommand), "usage missing {subcommand}");
        }
        assert!(!message.contains(&["terminal", "error"].join(" ")));
    }
}
