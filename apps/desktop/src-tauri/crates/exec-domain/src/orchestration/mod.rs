//! Portable orchestration policy, routing, skills, and terminal classification.

pub mod address;
pub mod adhoc_spec;
pub mod agent_views;
pub mod authority;
pub mod brief;
pub mod builtins;
pub mod delegate;
pub mod delegate_item;
pub mod delegation_policy;
pub mod dependency_graph;
pub mod dispatcher;
pub mod eligibility;
pub mod envelope;
pub mod events;
pub mod launch_profile;
pub mod message;
pub mod notifier;
pub mod outgoing;
pub mod refusal;
pub mod report;
mod retry;
mod retry_brief;
pub mod role_resolver;
pub mod role_snapshot;
pub mod routes;
pub mod service;
pub mod skills;
mod stop;
pub mod support;
pub mod terminal;
mod terminal_start;
pub mod types;
pub mod wake;
mod wire_enum;
pub mod worktree_port;
pub mod worktree_swarm;

pub use retry::retry_worker;
pub use stop::{stop_worker, stop_workers_for_conversation};
pub use terminal_start::start_terminal_worker;

#[cfg(test)]
mod address_tests;
#[cfg(test)]
mod adhoc_spec_tests;
#[cfg(test)]
mod agent_events_tests;
#[cfg(test)]
mod authority_tests;
#[cfg(test)]
mod brief_tests;
#[cfg(test)]
mod dispatcher_fixture;
#[cfg(test)]
mod dispatcher_tests;

#[cfg(test)]
mod dispatcher_session_tests;
#[cfg(test)]
mod envelope_tests;
#[cfg(test)]
mod message_tests;
#[cfg(test)]
mod notifier_tests;
#[cfg(test)]
mod outgoing_tests;
#[cfg(test)]
mod personal_browser_tests;
#[cfg(test)]
mod personal_independence_tests;
#[cfg(test)]
mod personal_lifetime_fixture;
#[cfg(test)]
mod personal_lifetime_tests;
#[cfg(test)]
mod personal_owner_tests;
#[cfg(test)]
mod role_resolver_fixture;
#[cfg(test)]
mod role_resolver_guard_tests;
#[cfg(test)]
mod role_resolver_read_only_tests;
#[cfg(test)]
mod role_resolver_tests;
#[cfg(test)]
mod service_bind_tests;
#[cfg(test)]
mod service_catalog_tests;
#[cfg(test)]
mod service_delegate_fixture;
#[cfg(test)]
mod service_delegate_limits_tests;
#[cfg(test)]
mod service_delegate_notice_tests;
#[cfg(test)]
mod service_delegate_tests;
#[cfg(test)]
mod service_finalize_tests;
#[cfg(test)]
pub(crate) mod service_fixture;
#[cfg(test)]
mod service_inbox_tests;
#[cfg(test)]
mod service_lease_tests;
#[cfg(test)]
mod service_ledger_regression_tests;
#[cfg(test)]
mod service_promote_tests;
#[cfg(test)]
mod service_reconcile_tests;
#[cfg(test)]
mod service_retirement_tests;
#[cfg(test)]
mod service_roster_tests;
#[cfg(test)]
mod service_status_tests;
#[cfg(test)]
mod service_stop_tests;
#[cfg(test)]
mod service_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod worktree_swarm_cow_tests;
#[cfg(test)]
mod worktree_swarm_fixture;
#[cfg(test)]
mod worktree_swarm_promote_tests;
#[cfg(test)]
mod worktree_swarm_tests;

#[cfg(test)]
mod unified_run_model_characterization_tests;
