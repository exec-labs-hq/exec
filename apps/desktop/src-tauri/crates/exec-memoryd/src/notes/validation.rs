use super::{NoteError, Result};

pub(crate) fn invalid(message: &str) -> NoteError {
    NoteError::Invalid(message.into())
}
pub(crate) fn valid_id(id: &str) -> Result<()> {
    let uuid = id
        .strip_prefix("mem_")
        .ok_or_else(|| invalid("bad memory id"))?;
    let parsed = uuid::Uuid::parse_str(uuid).map_err(|_| invalid("bad memory id"))?;
    if parsed.to_string() != uuid {
        return Err(invalid("noncanonical memory id"));
    }
    Ok(())
}
pub(crate) fn valid_time(time: &str) -> Result<()> {
    if chrono::DateTime::parse_from_rfc3339(time)
        .map(|value| value.format("%Y-%m-%dT%H:%M:%SZ").to_string())
        .ok()
        .as_deref()
        != Some(time)
    {
        return Err(invalid("bad timestamp"));
    }
    Ok(())
}
pub(crate) fn valid_actor(actor: &str) -> Result<()> {
    if actor == "user" || actor == "agent" {
        return Ok(());
    }
    let Some(id) = actor.strip_prefix("agent:") else {
        return Err(invalid("bad actor"));
    };
    if id.is_empty()
        || id.len() > 80
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-".contains(c))
    {
        return Err(invalid("bad actor"));
    }
    Ok(())
}
pub(crate) fn limited(text: &str, max: usize) -> Result<()> {
    if text.chars().count() > max || text.chars().any(char::is_control) {
        return Err(invalid("invalid header value"));
    }
    Ok(())
}
