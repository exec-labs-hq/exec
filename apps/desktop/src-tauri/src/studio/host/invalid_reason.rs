//! Why a canvas call was invalid, from the host's `invalid_arguments` `details`.
//! The host sends `{reason, field?}`. Only a `reason` from the closed list below is accepted and the
//! text shown is owned here; `field` must be a short identifier path. Nothing else the host sent is
//! forwarded, so an agent learns what to fix without ever receiving host or user-supplied text.
//! Native code that refuses a call itself builds its error from the same list (`bad_option`,
//! `bad_open`), so every reason an agent can read has one owner and one next step.
use exec_domain::reliability::ServiceError;
use serde_json::Value;

/// What an agent should do after a refusal. Owned here, per reason, so a hint is never circular
/// (for example "call canvas_tool_schema" in answer to a bad `canvas_tool_schema` call).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NextStep {
    /// The exact arguments of the tool that was called.
    Schema,
    /// The list of tools, for a name that is not one.
    Tools,
    /// The image models and the values each one accepts.
    Models,
    /// The two accepted shapes of `canvas_open`.
    Open,
    /// How to look up a real icon name.
    Icons,
}

impl NextStep {
    pub(crate) fn copy(self) -> &'static str {
        match self {
            Self::Schema => "Call canvas_tool_schema for this tool's exact arguments.",
            Self::Tools => "Call canvas_tools to list the tools.",
            Self::Models => "Call canvas_models for the allowed values.",
            Self::Open => {
                "Pass {\"canvas\":\"<id>\"} to open one, or {\"create\":{\"title\":\"<name>\"}} to make one."
            }
            Self::Icons => "Find a name with canvas_call and name search_icons.",
        }
    }
}

struct Reason {
    key: &'static str,
    copy: &'static str,
    next: NextStep,
}

const fn reason(key: &'static str, copy: &'static str, next: NextStep) -> Reason {
    Reason { key, copy, next }
}

/// The reasons the host may send, in the order of `INVALID_REASONS` in the host's
/// `tools/src/invalid-input.ts`. A parity test keeps the two lists equal.
const HOST_REASONS: [Reason; 9] = [
    reason(
        "missing_field",
        "A required field is missing",
        NextStep::Schema,
    ),
    reason(
        "bad_value",
        "A field has a value that is not allowed",
        NextStep::Schema,
    ),
    reason(
        "unknown_field",
        "A field is not recognised",
        NextStep::Schema,
    ),
    reason(
        "unknown_node",
        "A node id was not found on this page",
        NextStep::Schema,
    ),
    reason(
        "jsx_syntax",
        "The design JSX has a syntax error",
        NextStep::Schema,
    ),
    reason(
        "jsx_error",
        "The design JSX could not render",
        NextStep::Schema,
    ),
    reason(
        "unknown_icon",
        "An <Icon> name was not found. Use name=\"lucide:<name>\" with no layer name",
        NextStep::Icons,
    ),
    reason(
        "unknown_name",
        "The JSX uses a name that is not defined",
        NextStep::Schema,
    ),
    reason(
        "unknown_tool",
        "That tool name is not listed",
        NextStep::Tools,
    ),
];
/// Built only by native code (`bad_option`, `bad_open`). Never accepted from the host, so a host refusal
/// cannot carry another tool's next step.
const BAD_OPTION: Reason = reason(
    "bad_option",
    "An image setting has a value this model does not allow",
    NextStep::Models,
);
const BAD_OPEN: Reason = reason(
    "bad_open",
    "The canvas_open arguments are not valid",
    NextStep::Open,
);
const NATIVE_REASONS: [Reason; 2] = [BAD_OPTION, BAD_OPEN];
const MAX_FIELD: usize = 64;

fn valid_field(field: &str) -> bool {
    (1..=MAX_FIELD).contains(&field.len())
        && field
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'$' | b'.'))
}

/// The one message `reason` produces: its copy, with `field` only when it is a short identifier path.
fn message(reason: &Reason, field: Option<&str>) -> String {
    match field.filter(|field| valid_field(field)) {
        Some(field) => format!("{} (field: {field}).", reason.copy),
        None => format!("{}.", reason.copy),
    }
}

fn describe(reason: &Reason, field: Option<&str>) -> ServiceError {
    ServiceError::new("invalid_arguments", message(reason, field), false)
}

/// `Some` only for details carrying a reason the host may send; anything else keeps the generic copy.
pub(crate) fn from_details(details: Option<&Value>) -> Option<ServiceError> {
    let details = details?.as_object()?;
    let key = details.get("reason")?.as_str()?;
    let reason = HOST_REASONS.iter().find(|reason| reason.key == key)?;
    Some(describe(
        reason,
        details.get("field").and_then(Value::as_str),
    ))
}

/// A native refusal of an image setting. `field` is a path such as `params.aspect_ratio`.
pub(crate) fn bad_option(field: &str) -> ServiceError {
    describe(&BAD_OPTION, Some(field))
}

/// A native refusal of the `canvas_open` arguments. `field` is `canvas`, `create` or `create.<key>`.
pub(crate) fn bad_open(field: &str) -> ServiceError {
    describe(&BAD_OPEN, Some(field))
}

/// Whether `text` is exactly a message `message` could have built for `reason`. Exact, so text that only
/// starts with a reason's copy is never mistaken for native copy and repeated.
fn is_message_of(reason: &Reason, text: &str) -> bool {
    let Some(rest) = text.strip_prefix(reason.copy) else {
        return false;
    };
    rest == "."
        || rest
            .strip_prefix(" (field: ")
            .and_then(|rest| rest.strip_suffix(")."))
            .is_some_and(valid_field)
}

/// The next step for `message` when this module produced it, so MCP publication may repeat it. `None`
/// for any other text, which then keeps the generic copy.
pub(crate) fn next_step(message: &str) -> Option<NextStep> {
    HOST_REASONS
        .iter()
        .chain(&NATIVE_REASONS)
        .find(|reason| is_message_of(reason, message))
        .map(|reason| reason.next)
}

#[cfg(test)]
#[path = "invalid_reason_tests.rs"]
mod tests;
