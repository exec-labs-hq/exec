use super::*;

pub fn safe_target_from_protocol(target: &HarnessSafeTarget) -> Result<SafeTarget, LedgerError> {
    match target {
        HarnessSafeTarget::File { path } => Ok(SafeTarget::File { path: path.clone() }),
        HarnessSafeTarget::Url { url } => Ok(SafeTarget::Url { url: url.clone() }),
        HarnessSafeTarget::Source { path, line, column } => Ok(SafeTarget::Source {
            path: path.clone(),
            line: (*line).try_into().map_err(|_| {
                LedgerError::InvalidEvent("source reference line is invalid".into())
            })?,
            column: column
                .map(|value| {
                    value.try_into().map_err(|_| {
                        LedgerError::InvalidEvent("source reference column is invalid".into())
                    })
                })
                .transpose()?,
        }),
        HarnessSafeTarget::Unavailable => Ok(SafeTarget::Unavailable),
    }
}

pub fn terminal_state_for_event(status: TurnEventStatus) -> TurnTerminalState {
    match status {
        TurnEventStatus::Completed => TurnTerminalState::Completed,
        TurnEventStatus::Interrupted => TurnTerminalState::Interrupted,
        TurnEventStatus::Failed => TurnTerminalState::Failed,
        TurnEventStatus::Cancelled => TurnTerminalState::Cancelled,
        TurnEventStatus::Started => unreachable!("started turns have no terminal state"),
    }
}
