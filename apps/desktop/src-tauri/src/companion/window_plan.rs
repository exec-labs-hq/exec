use std::time::{Duration, Instant};

use super::{FULL, LAUNCHER};

/// Let the live pill finish its 180ms fade before shrinking its native window.
pub(super) const EXIT: Duration = Duration::from_millis(220);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum IdlePlan {
    Absent,
    ShowFull { build: bool },
    ShowLauncher { build: bool },
    WaitExit { deadline_after: Duration },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ExitDecision {
    Pending(Duration),
    Stale,
    ShowLauncher,
    HideWindow,
}

pub(super) fn settle_size(
    has_state: bool,
    launcher: bool,
    dictation_corner: bool,
    dictation_full: bool,
) -> Option<(i32, i32)> {
    if has_state || dictation_full {
        Some(FULL)
    } else if launcher || dictation_corner {
        Some(LAUNCHER)
    } else {
        None
    }
}

pub(super) fn should_hide_now(
    has_state: bool,
    launcher: bool,
    dictation_corner: bool,
    dictation_full: bool,
) -> bool {
    !has_state && !launcher && !dictation_corner && !dictation_full
}

pub(super) fn plan_idle(
    window_exists: bool,
    visible: bool,
    width: i32,
    launcher: bool,
    dictation_corner: bool,
    dictation_full: bool,
) -> IdlePlan {
    if dictation_full {
        return IdlePlan::ShowFull {
            build: !window_exists,
        };
    }
    let wanted = launcher || dictation_corner;
    if !window_exists {
        return if wanted {
            IdlePlan::ShowLauncher { build: true }
        } else {
            IdlePlan::Absent
        };
    }
    if wanted && (!visible || width == LAUNCHER.0) {
        IdlePlan::ShowLauncher { build: false }
    } else {
        IdlePlan::WaitExit {
            deadline_after: EXIT,
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn decide_exit(
    now: Instant,
    deadline: Instant,
    armed_turn: u64,
    latest_turn: u64,
    has_state: bool,
    launcher: bool,
    dictation_corner: bool,
    dictation_full: bool,
) -> ExitDecision {
    if now < deadline {
        return ExitDecision::Pending(deadline.saturating_duration_since(now));
    }
    if armed_turn != latest_turn || has_state || dictation_full {
        return ExitDecision::Stale;
    }
    if launcher || dictation_corner {
        ExitDecision::ShowLauncher
    } else {
        ExitDecision::HideWindow
    }
}
