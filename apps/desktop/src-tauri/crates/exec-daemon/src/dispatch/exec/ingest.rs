use std::fs;
use std::io;
use std::path::Path;

use exec_domain::cloud_api::plans::observe_task;
use exec_domain::exec::{digest_hex, disk_error, valid_slug};
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::super::support::to_json;
use super::common::{authorized_root, invalid_request};
use crate::services::Services;

pub(super) fn run(
    services: &Services,
    user_id: String,
    args: Args,
) -> Result<serde_json::Value, ServiceError> {
    if !valid_slug(&args.slug) {
        return Err(invalid_request());
    }
    let root = authorized_root(services, args.worktree_path, user_id)?;
    let tasks = read_progress_tasks(&root, &args.slug).map_err(|_| disk_error())?;
    let scanned = tasks.len();
    let mut transitioned = 0;
    for task in tasks {
        let payload = serde_json::json!({
            "execTaskId": task.exec_task_id,
            "checked": task.checked,
            "evidence": task.evidence,
            "digest": task.digest,
            "source": "harness",
        });
        if let Ok(value) = services.runtime.block_on(observe_task(
            services.cloud.as_ref(),
            &args.organization_id,
            &args.plan_id,
            payload,
        )) {
            if value
                .get("transitioned")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false)
            {
                transitioned += 1;
            }
        }
    }
    to_json(&ResultSummary {
        scanned,
        transitioned,
    })
}

fn read_progress_tasks(root: &Path, slug: &str) -> io::Result<Vec<ObservedTask>> {
    let directory = root
        .join(".exec")
        .join("plans")
        .join(slug)
        .join("progress")
        .join("tasks");
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut tasks = Vec::new();
    for entry in entries {
        let entry = entry?;
        if entry
            .path()
            .extension()
            .and_then(|extension| extension.to_str())
            != Some("md")
        {
            continue;
        }
        let content = fs::read_to_string(entry.path())?;
        if let Some(task) = parse_progress_task(&content) {
            tasks.push(task);
        }
    }
    Ok(tasks)
}

fn parse_progress_task(content: &str) -> Option<ObservedTask> {
    let lines: Vec<_> = content.lines().collect();
    for (index, line) in lines.iter().enumerate() {
        let start = line.find("exec:task=")? + "exec:task=".len();
        let exec_task_id: String = line[start..]
            .chars()
            .take_while(|character| {
                character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-')
            })
            .collect();
        if exec_task_id.is_empty() {
            continue;
        }
        let checked = if line.contains("[x]") || line.contains("[X]") {
            true
        } else if line.contains("[ ]") {
            false
        } else {
            return None;
        };
        let mut evidence = String::new();
        for next in &lines[index + 1..] {
            let trimmed = next.trim();
            if trimmed.is_empty() {
                if !evidence.is_empty() {
                    break;
                }
                continue;
            }
            if !evidence.is_empty() {
                evidence.push(' ')
            }
            evidence.push_str(trimmed);
            if evidence.len() >= 2_048 {
                evidence.truncate(2_048);
                break;
            }
        }
        return Some(ObservedTask {
            exec_task_id,
            checked,
            evidence,
            digest: digest_hex(content.as_bytes()),
        });
    }
    None
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct Args {
    organization_id: String,
    plan_id: String,
    slug: String,
    worktree_path: String,
}

#[derive(Serialize)]
struct ResultSummary {
    scanned: usize,
    transitioned: usize,
}

struct ObservedTask {
    exec_task_id: String,
    checked: bool,
    evidence: String,
    digest: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_parser_requires_a_marked_checkbox() {
        assert!(parse_progress_task("<!-- exec:task=task-1 -->").is_none());
        assert!(parse_progress_task(
            "<!-- exec:task=task-1 -->\n- [x] Done <!-- exec:task=task-2 -->"
        )
        .is_none());
        let task = parse_progress_task("- [x] Done <!-- exec:task=task-1 -->\nProof\n").unwrap();
        assert_eq!(task.exec_task_id, "task-1");
        assert!(task.checked);
        assert_eq!(task.evidence, "Proof");
    }
}
