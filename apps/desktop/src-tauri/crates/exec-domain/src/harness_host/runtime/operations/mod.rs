//! Non-command Harness Host operations.

pub mod artifacts;
pub mod canvas;
pub mod connection_check;
mod connection_check_classify;
pub mod conversation_engine;
pub mod conversations;
pub mod credentials;
pub mod diagnostics;
pub mod discovery;
pub mod document;
pub mod install;
#[cfg(any(target_os = "macos", test))]
mod install_script;
#[cfg(target_os = "macos")]
mod install_terminal_macos;
pub mod personal_bot;
pub mod personal_engine;
mod personal_engine_fence;
pub mod personal_identity;
mod plan_approval;
pub mod session_interaction;
pub mod session_lifecycle;
mod session_prepare;
pub mod session_send;
#[cfg(test)]
mod session_send_busy_tests;
#[cfg(test)]
mod session_send_fixture;
mod session_send_request;
#[cfg(test)]
mod session_send_request_tests;
pub mod session_steer;
#[cfg(test)]
mod session_steer_tests;
pub mod settings;
mod sign_in_launcher;
mod sign_in_terminal_macos;
pub mod transcript;
