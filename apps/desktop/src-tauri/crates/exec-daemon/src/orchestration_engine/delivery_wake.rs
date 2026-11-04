//! Deliver one bounded batch to a parked agent, including system settlement notices.

use super::{
    claim, complete, release, render_row, MessageRow, Rec, Store, SwarmExecutors, PHASE_SQL,
};
use exec_domain::sessions::spec::MAX_MANAGED_PROMPT_BYTES;

#[path = "delivery_personal_wake.rs"]
mod personal;

/// `None` leaves an interrupt to the interrupt-safe path in the pump.
pub(super) fn parked(
    store: &Store,
    executors: &SwarmExecutors,
    recipient: &Rec,
    rows: &[(MessageRow, Option<i64>)],
    now: i64,
) -> Result<Option<u32>, String> {
    let mut prompt = String::new();
    let mut claimed: Vec<(String, String)> = Vec::new();
    let mut claimed_rows = Vec::new();
    for (message, interrupt_started) in rows {
        if message.interrupt || interrupt_started.is_some() {
            if claimed.is_empty() {
                return Ok(None);
            }
            break;
        }
        let rendered = render_row(message);
        let separator = if prompt.is_empty() { "" } else { "\n\n" };
        if prompt.len() + separator.len() + rendered.len() > MAX_MANAGED_PROMPT_BYTES {
            break;
        }
        let token = format!("claim-{}-{now}", message.message_id);
        match claim(store, &message.message_id, &token, now) {
            Ok(true) => {}
            Ok(false) => break,
            Err(error) => {
                for (id, token) in &claimed {
                    release(store, id, token, None)?;
                }
                return Err(error);
            }
        }
        prompt.push_str(separator);
        prompt.push_str(&rendered);
        claimed.push((message.message_id.clone(), token));
        claimed_rows.push((message, *interrupt_started));
    }
    if claimed.is_empty() {
        return Ok(Some(0));
    }
    match personal::admit(store, recipient, &claimed_rows, now) {
        Ok(true) => {}
        outcome => {
            for (id, token) in &claimed {
                release(store, id, token, None)?;
            }
            return outcome.map(|_| Some(0));
        }
    }
    if executors
        .managed
        .deliver_prompt(&recipient.4, &prompt, now)
        .is_err()
    {
        for (id, token) in &claimed {
            release(store, id, token, None)?;
        }
        return Ok(Some(0));
    }
    store
        .lock_connection()?
        .execute(
            PHASE_SQL,
            (&recipient.0, "running", Option::<&str>::None, now),
        )
        .map_err(|e| e.to_string())?;
    for (id, token) in &claimed {
        complete(store, id, token, "wake", now)?;
    }
    Ok(Some(claimed.len() as u32))
}
