//! Pure parse of the `canvas_open` arguments (contracts 12.1, "Native canvas-open argument parser (S9)").
//! `native::open` calls it before locate, authorization or creation; it performs no I/O and holds no state.
//! Refusals name the offending field with fixed copy (`invalid_reason::bad_open`) and never echo input;
//! accepted strings are returned unmodified. Native worktree authority (the daemon) still decides access.
use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use crate::studio::host::invalid_reason::bad_open;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum OpenRequest {
    Existing {
        canvas: String,
    },
    /// `worktree` is `None` only when the key is absent and the session has no hello workspace; the
    /// daemon then derives the target from the call's verified principal (a personal chat's folder).
    Create {
        title: String,
        worktree: Option<String>,
        draft: bool,
        import_motion: Option<String>,
    },
}

/// Nonblank after trim and at most `maximum` UTF-8 bytes (the daemon's worktree and identity rule).
fn bounded(text: &str, maximum: usize) -> bool {
    !text.trim().is_empty() && text.len() <= maximum
}

pub(super) fn parse_open(
    args: &Map<String, Value>,
    hello_workspace: Option<&str>,
) -> Result<OpenRequest, ServiceError> {
    let canvas = args
        .get("canvas")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let create = args.get("create").and_then(Value::as_object);
    if canvas.is_some() == create.is_some() || args.len() != 1 {
        // The agent sent both, neither, a wrong type or an extra key: point at the key it did use.
        return Err(bad_open(if args.contains_key("create") {
            "create"
        } else {
            "canvas"
        }));
    }
    match (canvas, create) {
        (Some(canvas), None) if bounded(&canvas, 512) => Ok(OpenRequest::Existing { canvas }),
        (None, Some(create)) => {
            if create.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "title" | "worktree" | "draft" | "import_motion"
                )
            }) {
                return Err(bad_open("create"));
            }
            let title = create
                .get("title")
                .and_then(Value::as_str)
                .filter(|t| !t.is_empty() && t.len() <= 256)
                .ok_or_else(|| bad_open("create.title"))?;
            // Explicit create.worktree wins; only an ABSENT key uses the admitted hello workspace, and a present
            // value of any other type or shape never falls back. The daemon requires the result to be owned.
            let draft = match create.get("draft") {
                None => false,
                Some(Value::Bool(value)) => *value,
                _ => return Err(bad_open("create")),
            };
            if draft && create.contains_key("worktree") {
                return Err(bad_open("create.worktree"));
            }
            let worktree = match create.get("worktree") {
                None => {
                    if draft {
                        None
                    } else {
                        hello_workspace.map(str::to_owned)
                    }
                }
                Some(Value::String(path)) if bounded(path, 4096) => Some(path.clone()),
                Some(_) => return Err(bad_open("create.worktree")),
            };
            let import_motion = match create.get("import_motion") {
                None => None,
                Some(_) if draft => return Err(bad_open("create.import_motion")),
                Some(Value::String(rel)) if bounded(rel, 1024) => Some(rel.clone()),
                Some(_) => return Err(bad_open("create.import_motion")),
            };
            Ok(OpenRequest::Create {
                title: title.to_owned(),
                worktree,
                draft,
                import_motion,
            })
        }
        _ => Err(bad_open("canvas")),
    }
}

#[cfg(test)]
#[path = "open_args_tests.rs"]
mod tests;
