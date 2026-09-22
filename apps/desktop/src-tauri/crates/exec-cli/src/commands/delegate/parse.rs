use std::collections::{BTreeMap, BTreeSet};

use super::{usage, DelegateCommand};

pub fn parse(mut args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let head = args.next();
    let subcommand = args.next();
    match (head.as_deref(), subcommand.as_deref()) {
        (Some("whoami"), None) | (Some("delegate"), Some("whoami")) => {
            reject_remaining(args)?;
            Ok(DelegateCommand::Whoami)
        }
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
) -> Result<BTreeMap<String, String>, String> {
    let mut values = BTreeMap::new();
    while let Some(flag) = args.next() {
        let key = flag.strip_prefix("--").ok_or_else(usage)?;
        if !allowed.contains(&key) {
            return Err(format!(
                "unknown flag '--{key}'. Allowed flags: {}",
                allowed.join(", ")
            ));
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

fn required_flag(values: &mut BTreeMap<String, String>, key: &str) -> Result<String, String> {
    values.remove(key).ok_or_else(usage)
}

fn optional_flag(values: &mut BTreeMap<String, String>, key: &str) -> Option<String> {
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
    let thread_id = optional_flag(&mut values, "thread");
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
    let mut ids = BTreeSet::new();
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
        &[
            "role",
            "task",
            "title",
            "agent",
            "idempotency-key",
            "thread",
        ],
    )?;
    let role_id = required_flag(&mut values, "role")?;
    let task = required_flag(&mut values, "task")?;
    let title = optional_flag(&mut values, "title");
    let requested_agent_id = optional_flag(&mut values, "agent");
    let idempotency_key = optional_flag(&mut values, "idempotency-key");
    let _thread_id = optional_flag(&mut values, "thread");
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
    let mut values = collect_flags(
        args,
        &[
            "worker",
            "generation",
            "summary",
            "artifact",
            "request-id",
            "kind",
            "thread",
        ],
    )?;
    let worker_id = optional_flag(&mut values, "worker");
    let generation = optional_flag(&mut values, "generation")
        .map(|value| parse_generation(&value))
        .transpose()?;
    let summary = required_flag(&mut values, "summary")?;
    let artifact = optional_flag(&mut values, "artifact");
    let request_id = optional_flag(&mut values, "request-id");
    let kind = optional_flag(&mut values, "kind");
    let _thread_id = optional_flag(&mut values, "thread");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Report {
        worker_id,
        generation,
        summary,
        artifact,
        request_id,
        kind,
    })
}

fn parse_ask(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    let mut values = collect_flags(args, &["worker", "generation", "question", "request-id"])?;
    let worker_id = optional_flag(&mut values, "worker");
    let generation = optional_flag(&mut values, "generation")
        .map(|value| parse_generation(&value))
        .transpose()?;
    let question = required_flag(&mut values, "question")?;
    let request_id = optional_flag(&mut values, "request-id");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Ask {
        worker_id,
        generation,
        question,
        request_id,
    })
}

fn parse_message(args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    // `--interrupt` is a valueless boolean, so it is lifted out before the
    // shared value-flag parser, which requires every flag to carry a value.
    let mut interrupt = false;
    let mut rest = Vec::new();
    for arg in args {
        if arg == "--interrupt" {
            if interrupt {
                return Err(usage());
            }
            interrupt = true;
        } else {
            rest.push(arg);
        }
    }
    let mut values = collect_flags(rest.into_iter(), &["worker", "text", "question-id"])?;
    let worker_id = required_flag(&mut values, "worker")?;
    let text = required_flag(&mut values, "text")?;
    let question_id = optional_flag(&mut values, "question-id");
    if !values.is_empty() {
        return Err(usage());
    }
    Ok(DelegateCommand::Message {
        worker_id,
        text,
        question_id,
        interrupt,
    })
}
