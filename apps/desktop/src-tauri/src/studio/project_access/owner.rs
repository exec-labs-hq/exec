use super::*;

pub(super) fn require_owner(state: &StudioState, owner: &Grant) -> Result<(), ServiceError> {
    state.require_epoch(owner.local_epoch)?;
    let current = state
        .auth
        .verified_principal_parts()
        .map(|parts| format!("person:{}", parts.0));
    if current.as_deref() != Some(owner.actor.as_str()) || !owner.actor.starts_with("person:") {
        return Err(errors::unavailable());
    }
    Ok(())
}
