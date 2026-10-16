//! `artifact_inspect`: an agent checks the real render of an artifact.
//!
//! The agent gets its own hidden page per artifact (`inspect_pages.rs`), built exactly like the
//! person's: same scheme, sandbox, and web storage. What it reads is what the person sees, with
//! no local server and nothing typed through a browser. Each call reports the page's errors.
use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};
use uuid::Uuid;

pub(crate) use super::inspect_pages::Inspections;
use super::inspect_pages::{ensure_page, schedule_reaper, wait_until_loaded};
use super::session::PageSession;
use crate::artifacts::files::{invalid, unavailable, ArtifactGrant, Root};
use crate::artifacts::operations::open_artifact;
use crate::artifacts::state::ArtifactState;
use crate::browser::mcp::{evaluate_on_page, run_page_tool};

const MAX_EXPRESSION_BYTES: usize = 16 * 1024;
const MAX_RESULT_BYTES: usize = super::inspect_output::MAX_RESULT_BYTES;

/// Run one `artifact_inspect` call on the artifact at `root`/`slug`.
pub(crate) fn run(
    app: &AppHandle,
    grant: &ArtifactGrant,
    root: Root,
    slug: &str,
    expected_id: &str,
    args: &Map<String, Value>,
) -> Result<Value, ServiceError> {
    let state = app
        .try_state::<Arc<ArtifactState>>()
        .map(|state| state.inner().clone())
        .ok_or_else(unavailable)?;
    let _operation = state.pages.inspections.try_enter().map_err(failed)?;
    // Start cleanup before any fallible admission/load/action work. Errors leave no orphan page.
    schedule_reaper(app, &state);
    let action = args.get("action").and_then(Value::as_str).unwrap_or("read");
    if !matches!(
        action,
        "read" | "reload" | "snapshot" | "click" | "type" | "scroll" | "press_key" | "evaluate"
    ) {
        return Err(invalid("Unknown artifact inspection action."));
    }
    let version = args.get("version").and_then(Value::as_str);
    let snapshot = open_artifact(grant, root, slug, Some(expected_id), version)?;
    let entry = snapshot
        .entry
        .clone()
        .ok_or_else(|| invalid("This artifact has no HTML page yet. Write index.html first."))?;
    let session = Arc::new(PageSession::new(
        grant,
        root,
        &snapshot.artifact_id,
        slug,
        snapshot.served_version_id.as_deref(),
        &entry,
    ));
    let revision = format!(
        "{}#{}#{entry}",
        snapshot.served_version_id.as_deref().unwrap_or("live"),
        snapshot.current_version
    );
    let page_key = format!("{}\n{}", grant.thread_id, snapshot.artifact_id);
    let label = ensure_page(
        app,
        &state,
        &page_key,
        session,
        &revision,
        action == "reload",
    )
    .map_err(failed)?;
    wait_until_loaded(&state, &label).map_err(failed)?;
    let mut result = act(app, &label, action, args).map_err(failed)?;
    if let Some(object) = result.as_object_mut() {
        object.remove("id");
        object.insert("errors".to_owned(), page_errors(app, &label));
        object.insert("version".to_owned(), json!(snapshot.active_version_id));
    }
    Ok(super::inspect_output::bounded(result))
}

fn failed(message: String) -> ServiceError {
    ServiceError::new("unavailable", super::inspect_output::error(&message), true)
}

fn act(
    app: &AppHandle,
    label: &str,
    action: &str,
    args: &Map<String, Value>,
) -> Result<Value, String> {
    let tool = match action {
        "read" | "reload" => "browser_read",
        "snapshot" => "browser_snapshot",
        "click" => "browser_click",
        "type" => "browser_type",
        "scroll" => "browser_scroll",
        "press_key" => "browser_press_key",
        "evaluate" => return evaluate(app, label, args),
        _ => return Err("Unknown action. Use read, snapshot, click, type, scroll, press_key, evaluate, or reload.".to_owned()),
    };
    run_page_tool(app, label, tool, args)
}

/// Run the agent's JavaScript expression in the page and return its JSON value. The page has
/// no network and no access to Exec, and the agent wrote its code, so this grants nothing new.
fn evaluate(app: &AppHandle, label: &str, args: &Map<String, Value>) -> Result<Value, String> {
    let expression = args
        .get("expression")
        .and_then(Value::as_str)
        .filter(|text| !text.trim().is_empty())
        .ok_or("'expression' is required for evaluate.")?;
    if expression.len() > MAX_EXPRESSION_BYTES {
        return Err(
            "The expression is too long. Put larger code in the artifact itself.".to_owned(),
        );
    }
    let id = Uuid::new_v4().simple().to_string();
    evaluate_on_page(app, label, &id, evaluate_script(&id, expression))
}

/// The expression is spliced as code: it is code by intent. The trailing newline ends any
/// line comment it carries. The page's policy forbids `eval`, so it cannot be used here.
fn evaluate_script(id: &str, expression: &str) -> String {
    let id_json = serde_json::to_string(id).expect("a string is valid JSON");
    let script = format!(
        "(function(id){{try{{var value=(function(){{return ({expression}\n);}})();         var text=JSON.stringify(value===undefined?null:value);if(text===undefined)text='null';         return {{id:id,ok:true,value:JSON.parse(text)}};}}         catch(e){{return {{id:id,error:String(e&&e.message?e.message:e)}};}}}})({id_json})"
    );
    crate::browser::mcp::bound_page_script(&script, id, MAX_RESULT_BYTES)
}

/// The errors the page recorded (see `diagnostics.js`). Best-effort: a page that cannot be
/// read reports that instead of hiding the action's result.
fn page_errors(app: &AppHandle, label: &str) -> Value {
    let id = Uuid::new_v4().simple().to_string();
    let script = evaluate_script(
        &id,
        "window.__execArtifactErrors ? window.__execArtifactErrors() : []",
    );
    match evaluate_on_page(app, label, &id, script) {
        Ok(result) if result.get("truncated").and_then(Value::as_bool) == Some(true) => {
            json!([{ "kind": "inspect", "message": "Page diagnostics exceeded the result limit.", "truncated": true }])
        }
        Ok(result) => result.get("value").cloned().unwrap_or_else(|| json!([])),
        Err(message) => json!([{ "kind": "inspect", "message": message }]),
    }
}

#[cfg(test)]
mod tests {
    use super::evaluate_script;

    #[test]
    fn thrown_page_errors_are_bounded_before_crossing_webkit() {
        let script = super::evaluate_script(
            "bounded",
            "(() => { throw Error('🦀'.repeat(1000000)); })()",
        );
        let result = std::process::Command::new("node")
            .args([
                "-e",
                &format!("process.stdout.write(JSON.stringify({script}))"),
            ])
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(
            result.stdout.len() <= 16_000,
            "{} bytes escaped the boundary",
            result.stdout.len()
        );
        let value: serde_json::Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(value["truncated"], true);
    }

    #[test]
    fn the_evaluated_expression_ends_any_trailing_line_comment() {
        let script = evaluate_script("abc", "1 + 1 // two");
        assert!(script.contains("return (1 + 1 // two\n);"));
        assert!(script.contains("(\"abc\")"));
    }
}
