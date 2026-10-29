//! `orchestration_report` on the wire: which report to read, and the page that comes back.

use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::store::orchestration::ReportPage;
use serde_json::{json, Value};

use super::arguments::{bad, object, optional, required, text};

const FIELDS: [&str; 2] = ["id", "offset"];

/// Which report to read, and where to start in it.
pub(super) fn arguments(arguments: &Value) -> Result<(String, usize), ServiceRefusal> {
    let object = object(arguments, &FIELDS, "")?;
    let id = required(object, "", "id", text)?;
    let offset = optional(object, "", "offset", Value::as_u64)?.unwrap_or(0);
    Ok((id, usize::try_from(offset).map_err(|_| bad("offset"))?))
}

pub(super) fn reply(page: &ReportPage) -> Value {
    let mut reply = json!({
        "id": page.id,
        "from": page.author_path,
        "chars": page.chars,
        "sha256": page.sha256,
        "offset": page.offset,
        "text": page.text,
    });
    if let Some(next) = page.next_offset {
        reply["nextOffset"] = json!(next);
    }
    reply
}
