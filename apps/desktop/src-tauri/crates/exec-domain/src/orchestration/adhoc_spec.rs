//! An on-the-fly worker: the `spec` an agent writes instead of naming a role.
//!
//! A spec is text and two flags, never a path, an environment, a skill, or a
//! planner. Every field is checked by hand rather than by serde so a refusal
//! names the exact field, and anything unknown is refused instead of ignored.

use serde_json::{Map, Value};

use crate::store::orchestration::MutationCapability;

pub const LABEL_MAX_CHARS: usize = 60;
pub const SUMMARY_MAX_CHARS: usize = 240;
pub const INSTRUCTIONS_MAX_CHARS: usize = 4000;
/// Longest agent, model, or effort id.
const ID_MAX_CHARS: usize = 100;

const SPEC_FIELDS: [&str; 9] = [
    "label",
    "summary",
    "instructions",
    "agent",
    "model",
    "effort",
    "mutation",
    "canDelegate",
    "fallback",
];
const CHOICE_FIELDS: [&str; 3] = ["agent", "model", "effort"];

/// The field that failed validation, as the caller wrote it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpecError {
    pub field: String,
}

/// One agent, with the model and effort to use on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentChoice {
    pub agent: String,
    pub model: Option<String>,
    pub effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdhocSpec {
    pub label: Option<String>,
    pub summary: Option<String>,
    pub instructions: String,
    pub primary: AgentChoice,
    /// `None` takes the default for the worker's isolation.
    pub mutation: Option<MutationCapability>,
    pub can_delegate: bool,
    pub fallback: Option<AgentChoice>,
}

fn invalid(field: &str) -> SpecError {
    SpecError {
        field: field.to_string(),
    }
}

/// An optional string field of 1 to `max` characters, free of control characters
/// except, where `multiline`, newline and tab.
fn text<'a>(
    object: &'a Map<String, Value>,
    field: &str,
    max: usize,
    multiline: bool,
) -> Result<Option<&'a str>, SpecError> {
    let Some(value) = object.get(field) else {
        return Ok(None);
    };
    let text = value.as_str().ok_or_else(|| invalid(field))?;
    let allowed = |c: char| !c.is_control() || (multiline && matches!(c, '\n' | '\t'));
    let length = text.chars().count();
    if length == 0 || length > max || !text.chars().all(allowed) {
        return Err(invalid(field));
    }
    Ok(Some(text))
}

fn only_known(object: &Map<String, Value>, known: &[&str], prefix: &str) -> Result<(), SpecError> {
    match object.keys().find(|key| !known.contains(&key.as_str())) {
        Some(key) => Err(invalid(&format!("{prefix}{key}"))),
        None => Ok(()),
    }
}

fn choice(object: &Map<String, Value>, prefix: &str) -> Result<AgentChoice, SpecError> {
    let field = |name: &str| format!("{prefix}{name}");
    let get = |name: &str| -> Result<Option<String>, SpecError> {
        Ok(text(object, name, ID_MAX_CHARS, false)
            .map_err(|_| invalid(&field(name)))?
            .map(str::to_string))
    };
    Ok(AgentChoice {
        agent: get("agent")?.ok_or_else(|| invalid(&field("agent")))?,
        model: get("model")?,
        effort: get("effort")?,
    })
}

/// Validate `value` as a spec.
pub fn parse(value: &Value) -> Result<AdhocSpec, SpecError> {
    let object = value.as_object().ok_or_else(|| invalid("spec"))?;
    only_known(object, &SPEC_FIELDS, "")?;
    let owned = |text: Option<&str>| text.map(str::to_string);
    let mutation = match object.get("mutation").map(Value::as_str) {
        None => None,
        Some(Some("read_only")) => Some(MutationCapability::ReadOnly),
        Some(Some("mutating")) => Some(MutationCapability::Mutating),
        Some(_) => return Err(invalid("mutation")),
    };
    let can_delegate = match object.get("canDelegate") {
        None => false,
        Some(value) => value.as_bool().ok_or_else(|| invalid("canDelegate"))?,
    };
    let primary = choice(object, "")?;
    let fallback = match object.get("fallback") {
        None => None,
        Some(Value::Object(inner)) => {
            only_known(inner, &CHOICE_FIELDS, "fallback.")?;
            Some(choice(inner, "fallback.")?)
        }
        Some(_) => return Err(invalid("fallback")),
    };
    if fallback.as_ref() == Some(&primary) {
        return Err(invalid("fallback"));
    }
    Ok(AdhocSpec {
        label: owned(text(object, "label", LABEL_MAX_CHARS, false)?),
        summary: owned(text(object, "summary", SUMMARY_MAX_CHARS, false)?),
        instructions: text(object, "instructions", INSTRUCTIONS_MAX_CHARS, true)?
            .ok_or_else(|| invalid("instructions"))?
            .to_string(),
        primary,
        mutation,
        can_delegate,
        fallback,
    })
}
