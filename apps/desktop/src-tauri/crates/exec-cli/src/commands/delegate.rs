#[derive(Debug, Eq, PartialEq)]
pub enum DelegateCommand {
    Catalog {
        role_id: Option<String>,
        thread_id: Option<String>,
    },
    /// Compact, cursor-paged list of this run's workers.
    ///
    /// The routine read: cheap enough to call every turn, and bounded by what
    /// changed rather than by how much work the run has ever done.
    List {
        thread_id: String,
        since: Option<String>,
        limit: Option<i64>,
    },
    Status {
        worker_id: Option<String>,
        acknowledged_entry_ids: Vec<String>,
    },
    StopSelf,
    Stop {
        worker_id: String,
    },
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
    Message {
        worker_id: String,
        text: String,
    },
}

impl DelegateCommand {
    pub fn operation(&self) -> &'static str {
        match self {
            Self::Catalog { .. } => "orchestration_delegation_catalog",
            Self::List { .. } => "run_list_workers",
            Self::Status {
                worker_id: None, ..
            } => "orchestration_get_thread",
            Self::Status {
                worker_id: Some(_), ..
            } => "run_delegation_status",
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
            Self::Catalog { role_id, thread_id } => {
                let mut payload = serde_json::json!({});
                if let Some(role_id) = role_id {
                    payload["role_id"] = serde_json::Value::String(role_id.clone());
                }
                if let Some(thread_id) = thread_id {
                    payload["thread_id"] = serde_json::Value::String(thread_id.clone());
                }
                payload
            }
            Self::List {
                thread_id,
                since,
                limit,
            } => {
                let mut payload = serde_json::json!({ "thread_id": thread_id });
                if let Some(since) = since {
                    payload["since"] = serde_json::Value::String(since.clone());
                }
                if let Some(limit) = limit {
                    payload["limit"] = serde_json::Value::Number((*limit).into());
                }
                payload
            }
            Self::Status {
                worker_id,
                acknowledged_entry_ids,
            } => match worker_id {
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
                let mut payload = serde_json::json!({ "role_id": role_id, "task": task });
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
        (Some("delegate"), Some("list")) => parse_list(args),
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
    let mut values = collect_flags(args, &["role", "thread"])?;
    let role_id = optional_flag(&mut values, "role");
    let thread_id = optional_flag(&mut values, "thread");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Catalog { role_id, thread_id })
}

fn parse_list(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["thread", "since", "limit"])?;
    let thread_id = required_flag(&mut values, "thread")?;
    let since = optional_flag(&mut values, "since");
    let limit = optional_flag(&mut values, "limit")
        .map(|value| value.trim().parse::<i64>().map_err(|_| usage()))
        .transpose()?;
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::List {
        thread_id,
        since,
        limit,
    })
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
    Ok(DelegateCommand::Status {
        worker_id,
        acknowledged_entry_ids,
    })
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
    let mut values = collect_flags(args, &["role", "task", "title", "agent", "idempotency-key"])?;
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
    "usage: execctl delegate <catalog [--role <role>] [--thread <id>]|list --thread <id> [--since <cursor>] [--limit <n>]|status [--worker <id> [--ack <entry-id,...>]]|stop-self|stop --worker <id>|start --role <role> --task <task> [--title <title>] [--agent <agent>] [--idempotency-key <key>]|report --worker <id> --generation <n> --summary <text> [--artifact <ref>]|ask --worker <id> --generation <n> --question <text>|message --worker <id> --text <text>>".to_owned()
}

#[cfg(test)]
#[path = "delegate/tests.rs"]
mod tests;
