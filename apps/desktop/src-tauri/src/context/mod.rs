//! Desktop context — the app's peripheral vision (report §11.4).
//!
//! Why: the agent's help is only useful if it knows *where* the user is
//! (terminal vs editor drives insertion strategy and system context), and the
//! overlay must refuse to wake over password managers (report §2.3). Without
//! this module the agent pastes blind and can listen where it never should.
//! How it fits: OS frontmost-app poll → [`FocusedApp`] snapshot on a watch
//! channel → the hotkey handler's wake-suppression guard in main.rs (via
//! [`is_sensitive_context`]). That guard is the snapshot's ONLY consumer
//! today; feeding the focused-app context to the agent (insertion strategy,
//! system context) is future work - the Voice Input Host protocol carries no
//! message for it yet, so the host does not receive it.
//!
//! Plain English: one background helper asks the OS once a second "which app
//! is in front?", and only announces when the answer changes. A second, tiny
//! helper looks at that answer and says "this looks like a password app —
//! don't wake here". Nothing in this module records audio or touches the
//! network.

pub mod focused_app;
pub mod sensitive_field_guard;

// Seam re-exports, consumed by main.rs (watcher spawn + hotkey wake guard).
pub use focused_app::{spawn_focused_app_watcher, FocusedApp};
pub use sensitive_field_guard::is_sensitive_context;
