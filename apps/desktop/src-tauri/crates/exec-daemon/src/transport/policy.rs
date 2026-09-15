//! Explicit remote-admission policy for the non-shipping M9 harness.
//!
//! A remote test connection is deny-by-default. Adding a dispatch arm does
//! not make it network-safe: its payload may name a local path, depend on a
//! native credential callback, or launch a process. The small allowlist below
//! contains only daemon-owned state reads that accept no caller filesystem or
//! native secret authority.

use exec_domain::reliability::ServiceError;

/// The complete set of supported unary operations intentionally admitted by
/// the M9 test listener. Every other supported operation is local-only.
const REMOTE_SAFE_UNARY: &[&str] = &[
    "orchestration_builtin_roles",
    "orchestration_get_thread",
    "orchestration_list_active",
    "orchestration_thread_agents",
];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RemoteOperationScope {
    TransportSafe,
    LocalOnly,
    Unserved,
}

pub(crate) fn scope_for_unary(name: &str) -> RemoteOperationScope {
    if REMOTE_SAFE_UNARY.contains(&name) {
        RemoteOperationScope::TransportSafe
    } else if crate::dispatch::is_supported(name) {
        RemoteOperationScope::LocalOnly
    } else {
        RemoteOperationScope::Unserved
    }
}

pub(crate) fn allows_remote_unary(name: &str) -> bool {
    matches!(scope_for_unary(name), RemoteOperationScope::TransportSafe)
}

pub(crate) fn local_only_error() -> ServiceError {
    ServiceError::new(
        "local_only",
        "This operation is only available on this computer.",
        false,
    )
}

#[cfg(test)]
mod tests {
    use super::{scope_for_unary, RemoteOperationScope, REMOTE_SAFE_UNARY};

    #[derive(serde::Deserialize)]
    struct Inventory {
        commands: Vec<Command>,
    }

    #[derive(serde::Deserialize)]
    struct Command {
        name: String,
        scope: String,
        lane: String,
    }

    #[test]
    fn remote_admission_is_an_explicit_allowlist_over_the_generated_inventory() {
        let inventory: Inventory = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../../../packages/core/src/exec-protocol/command-inventory.generated.json"
        )))
        .expect("generated command inventory is valid JSON");
        let unary = inventory
            .commands
            .iter()
            .filter(|command| command.scope == "core" && command.lane == "unary")
            .map(|command| command.name.as_str())
            .collect::<Vec<_>>();

        assert!(REMOTE_SAFE_UNARY.iter().all(|name| unary.contains(name)));
        assert!(unary.iter().all(|name| {
            matches!(
                scope_for_unary(name),
                RemoteOperationScope::TransportSafe
                    | RemoteOperationScope::LocalOnly
                    | RemoteOperationScope::Unserved
            )
        }));
        assert!(
            unary
                .iter()
                .filter(|name| crate::dispatch::is_supported(name))
                .all(|name| { !matches!(scope_for_unary(name), RemoteOperationScope::Unserved) }),
            "every served core unary operation must be deliberately safe or local-only"
        );
    }
}
