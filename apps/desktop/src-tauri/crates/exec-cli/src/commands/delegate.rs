#[derive(Debug, Eq, PartialEq)]
pub enum DelegateCommand {
    Status,
    StopSelf,
    Start { role_id: String, task: String },
    Message { worker_id: String, text: String },
}

impl DelegateCommand {
    pub fn operation(&self) -> &'static str {
        match self {
            Self::Status => "orchestration_get_thread",
            Self::StopSelf => "orchestration_stop_worker",
            Self::Start { .. } => "orchestration_start_worker",
            Self::Message { .. } => "orchestration_send_worker_message",
        }
    }

    pub fn payload(&self) -> serde_json::Value {
        match self {
            Self::Status | Self::StopSelf => serde_json::json!({}),
            Self::Start { role_id, task } => {
                serde_json::json!({ "role_id": role_id, "task": task })
            }
            Self::Message { worker_id, text } => {
                serde_json::json!({ "worker_id": worker_id, "text": text })
            }
        }
    }
}

pub fn parse(mut args: impl Iterator<Item = String>) -> Result<DelegateCommand, String> {
    match (args.next().as_deref(), args.next().as_deref()) {
        (Some("delegate"), Some("status")) if args.next().is_none() => Ok(DelegateCommand::Status),
        (Some("delegate"), Some("stop-self")) if args.next().is_none() => {
            Ok(DelegateCommand::StopSelf)
        }
        (Some("delegate"), Some("start")) => named(args, "role", "task")
            .map(|(role_id, task)| DelegateCommand::Start { role_id, task }),
        (Some("delegate"), Some("message")) => named(args, "worker", "text")
            .map(|(worker_id, text)| DelegateCommand::Message { worker_id, text }),
        _ => Err(usage()),
    }
}

fn named(
    mut args: impl Iterator<Item = String>,
    first: &str,
    second: &str,
) -> Result<(String, String), String> {
    let mut values: std::collections::BTreeMap<String, String> = std::collections::BTreeMap::new();
    while let Some(flag) = args.next() {
        let key = flag.strip_prefix("--").ok_or_else(usage)?;
        if key != first && key != second {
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
    let first_value = values.remove(first).ok_or_else(usage)?;
    let second_value = values.remove(second).ok_or_else(usage)?;
    Ok((first_value, second_value))
}

fn usage() -> String {
    "usage: execctl delegate <status|stop-self|start --role <role> --task <task>|message --worker <id> --text <text>>".to_owned()
}

#[cfg(test)]
mod tests {
    use super::{parse, DelegateCommand};

    fn command(args: &[&str]) -> Result<DelegateCommand, String> {
        parse(args.iter().map(|arg| (*arg).to_owned()))
    }

    #[test]
    fn accepts_only_the_fixed_delegate_grammar() {
        assert_eq!(
            command(&["delegate", "status"]),
            Ok(DelegateCommand::Status)
        );
        assert_eq!(
            command(&["delegate", "stop-self"]),
            Ok(DelegateCommand::StopSelf)
        );
        assert_eq!(
            command(&["delegate", "start", "--role", "reviewer", "--task", "inspect"]),
            Ok(DelegateCommand::Start {
                role_id: "reviewer".into(),
                task: "inspect".into()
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
}
