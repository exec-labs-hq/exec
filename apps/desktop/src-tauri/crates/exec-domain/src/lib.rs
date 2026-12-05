//! Portable execution-domain logic without desktop-framework dependencies.
//!
//! The desktop shell and the daemon depend on this crate. Its public API is
//! intentionally capabilities and domain values, never a desktop application
//! handle or a transport handle.

pub mod agent_sessions;
pub mod auth_session;
pub mod cloud_api;
pub mod common;
pub mod diagnostics_bundle;
pub mod event_sink;
pub mod exec;
pub mod execution_context;
pub mod fs;
pub mod git;
pub mod harness_host;
pub mod lifecycle_switch;
pub mod loops;
pub mod manifests;
pub mod mcp_registration;
pub mod memory_hint;
pub mod notifications;
pub mod operation;
pub mod orchestration;
pub mod paths;
pub mod pty;
pub mod reliability;
pub mod repository_operations;
pub mod runs;
pub mod sessions;
pub mod storage;
pub mod store;
pub mod subscriber;
pub mod tasks;
pub mod terminal_agents;

pub use event_sink::{emit, EventScope, EventSink, NullEventSink, WireEventSink};
pub use execution_context::{AppContext, Clock, PrincipalProvider, SystemClock, VerifiedPrincipal};
pub use loops::settings::IsolationMode;
pub use sessions::spec::RunIsolationSpec;
pub use subscriber::SubscriberId;

pub const CRATE_PURPOSE: &str = "portable execution-domain logic";
