#[derive(Debug, Eq, PartialEq)]
pub enum DelegateCommand {
    Whoami,
    Catalog {
        role_id: Option<String>,
        thread_id: Option<String>,
    },
    /// Compact, cursor-paged list of this run's workers.
    ///
    /// The routine read: cheap enough to call every turn, and bounded by what
    /// changed rather than by how much work the run has ever done.
    List {
        thread_id: Option<String>,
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
        worker_id: Option<String>,
        generation: Option<i64>,
        summary: String,
        artifact: Option<String>,
        request_id: Option<String>,
        kind: Option<String>,
    },
    Ask {
        worker_id: Option<String>,
        generation: Option<i64>,
        question: String,
        request_id: Option<String>,
    },
    Message {
        worker_id: String,
        text: String,
        question_id: Option<String>,
        /// Cut the worker's current turn before delivering this message, to
        /// redirect a worker that is looping or going down the wrong path.
        interrupt: bool,
    },
}

impl DelegateCommand {
    pub fn operation(&self) -> &'static str {
        match self {
            Self::Whoami => "orchestration_whoami",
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
            Self::Whoami => serde_json::json!({}),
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
                let mut payload = serde_json::json!({});
                if let Some(thread_id) = thread_id {
                    payload["thread_id"] = serde_json::Value::String(thread_id.clone());
                }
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
                request_id,
                kind,
            } => {
                let mut payload = serde_json::json!({ "summary": summary });
                if let Some(worker_id) = worker_id {
                    payload["worker_id"] = serde_json::Value::String(worker_id.clone());
                }
                if let Some(generation) = generation {
                    payload["generation"] = serde_json::Value::Number((*generation).into());
                }
                if let Some(artifact) = artifact {
                    payload["artifact"] = serde_json::Value::String(artifact.clone());
                }
                if let Some(request_id) = request_id {
                    payload["request_id"] = serde_json::Value::String(request_id.clone());
                }
                if let Some(kind) = kind {
                    payload["kind"] = serde_json::Value::String(kind.clone());
                }
                payload
            }
            Self::Ask {
                worker_id,
                generation,
                question,
                request_id,
            } => {
                let mut payload = serde_json::json!({ "question": question });
                if let Some(worker_id) = worker_id {
                    payload["worker_id"] = serde_json::Value::String(worker_id.clone());
                }
                if let Some(generation) = generation {
                    payload["generation"] = serde_json::Value::Number((*generation).into());
                }
                if let Some(request_id) = request_id {
                    payload["request_id"] = serde_json::Value::String(request_id.clone());
                }
                payload
            }
            Self::Message {
                worker_id,
                text,
                question_id,
                interrupt,
            } => {
                let mut payload = serde_json::json!({ "worker_id": worker_id, "text": text });
                if let Some(question_id) = question_id {
                    payload["question_id"] = serde_json::Value::String(question_id.clone());
                }
                if *interrupt {
                    payload["interrupt"] = serde_json::Value::Bool(true);
                }
                payload
            }
        }
    }

    /// Build the payload a delegated worker sends to execd.
    ///
    /// The daemon still derives the authoritative actor identity from the
    /// capability. Resolving omitted values here keeps the CLI ergonomic and
    /// makes the signed file-control request self-describing without allowing
    /// the caller to impersonate another worker.
    pub fn payload_with_identity(
        &self,
        identity: &crate::identity::DelegatedIdentity,
    ) -> Result<serde_json::Value, String> {
        let mut payload = self.payload();
        match self {
            Self::Report {
                worker_id,
                generation,
                ..
            }
            | Self::Ask {
                worker_id,
                generation,
                ..
            } => {
                let worker_id = resolve_worker_id(identity, worker_id.as_deref())?;
                let generation = resolve_generation(identity, *generation)?;
                payload["worker_id"] = serde_json::Value::String(worker_id);
                payload["generation"] = serde_json::Value::Number(generation.into());
                Ok(payload)
            }
            Self::Status {
                worker_id: Some(worker_id),
                ..
            } if worker_id == "self" => {
                // Socket-mode workers do not receive the optional file-control
                // identity fields. Preserve `self` there so the daemon can
                // resolve it from the signed capability.
                if let Some(worker_id) = identity.worker_id.clone() {
                    payload["worker_id"] = serde_json::Value::String(worker_id);
                }
                Ok(payload)
            }
            _ => Ok(payload),
        }
    }
}

fn resolve_worker_id(
    identity: &crate::identity::DelegatedIdentity,
    supplied: Option<&str>,
) -> Result<String, String> {
    match supplied {
        Some(worker_id) if worker_id != "self" => Ok(worker_id.to_owned()),
        _ => identity
            .worker_id
            .clone()
            .ok_or_else(|| "this worker has no delegated worker id".to_owned()),
    }
}

fn resolve_generation(
    identity: &crate::identity::DelegatedIdentity,
    supplied: Option<i64>,
) -> Result<i64, String> {
    match supplied {
        Some(generation) => Ok(generation),
        None => identity
            .generation
            .and_then(|generation| i64::try_from(generation).ok())
            .ok_or_else(|| "this worker has no delegated generation".to_owned()),
    }
}

#[path = "delegate/errors.rs"]
pub(crate) mod errors;
#[path = "delegate/parse.rs"]
mod grammar;

pub use grammar::parse;

fn usage() -> String {
    "usage: execctl <whoami|delegate <catalog [--role <role>] [--thread <id>]|list [--thread <id>] [--since <cursor>] [--limit <n>]|status [--worker <id> [--ack <entry-id,...>]]|stop-self|stop --worker <id>|start --role <role> --task <task> [--title <title>] [--agent <agent>] [--idempotency-key <key>] [--thread <id>]|report [--worker <id>] [--generation <n>] --summary <text> [--artifact <ref>]|ask [--worker <id>] [--generation <n>] --question <text>|message --worker <id> --text <text> [--interrupt]>>".to_owned()
}

#[cfg(test)]
#[path = "delegate/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "delegate/identity_tests.rs"]
mod identity_tests;
