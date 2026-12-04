//! The words a dictation take is told in: events in, effects out, and the timings between them.
//!
//! Why: the machine, its runner and its tests all speak this vocabulary, so it sits apart from the
//! rules in `machine.rs` and stays plain data with no behavior.

/// How long the key must be held before it is dictation and not a stray tap.
pub const THRESHOLD_MS: u64 = 150;
/// The take warns this long after it starts, and ends itself at the cap.
pub const WARN_MS: u64 = 105_000;
pub const CAP_MS: u64 = 120_000;
/// The host answers every take itself; this only covers a host that died.
pub const BACKSTOP_MS: u64 = 15_000;
/// Accessibility and clipboard delivery must not leave the take stuck.
pub const DELIVERY_MS: u64 = 3_000;
/// The check mark is shown this long after a paste.
pub const FADE_MS: u64 = 900;
/// Text with nowhere to go is copied at once and the "copied" pill stays this long.
pub const KEPT_MS: u64 = 3_000;
/// How long a failed take's audio remains available to retry.
pub const RETRY_AUDIO_MS: u64 = 20_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Timer {
    Threshold,
    Warn,
    Cap,
    Backstop,
    Fade,
    Linger,
    RetryExpiry,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reason {
    Mic,
    Auth,
    /// The person's own provider key was refused. Only Settings can fix it.
    Key,
    Offline,
    Timeout,
    Upstream,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    Inserted,
    /// The target was absent, secure, unknown, changed, or could not confirm insertion.
    NoTarget,
    /// A text field was focused but the paste could not be done.
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserAction {
    Copy,
    Dismiss,
    Retry,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// The dictation key went down. `allowed` is false while dictation is off, signed out, or a call is up.
    KeyDown {
        take: String,
        allowed: bool,
    },
    KeyUp,
    /// Another key or a mouse button went down while the key was held: a shortcut.
    Abort,
    /// Escape, or a voice session taking the microphone: anything that ends the take from outside.
    Escape,
    Timer {
        timer: Timer,
        epoch: u64,
    },
    Result {
        take: String,
        text: String,
    },
    Failed {
        take: String,
        reason: Reason,
    },
    Delivered {
        take: String,
        outcome: Delivery,
    },
    Action(UserAction),
}

/// What the overlay draws. The pill carries no text: the person sees state, not words.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pill {
    Listening,
    /// Listening, close to the time cap.
    Warning,
    Transcribing,
    Inserted,
    NoField,
    Failed,
    FailedExpired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cue {
    Start,
    Stop,
    Warn,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EndReason {
    Released,
    Cap,
    Escape,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    HostStart(String),
    HostStop(String),
    HostCancel,
    HostRetry(String),
    Cue(Cue),
    Show(Pill),
    Hide,
    Arm {
        timer: Timer,
        ms: u64,
        epoch: u64,
    },
    Disarm(Timer),
    Deliver {
        take: String,
        text: String,
    },
    Copy(String),
    /// Tell the person why, as a toast. The pill itself carries no words.
    Notify(Reason),
    Ended(EndReason),
    Delivered(Delivery),
}
