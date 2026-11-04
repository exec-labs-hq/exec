//! The catalog reply surfaces whether a Host-attached worker could start now.

use exec_domain::orchestration::service::{Catalog, CatalogAdhoc, CatalogSwarm};
use exec_domain::store::orchestration::{CapacityView, MutationCapability};

use super::catalog;

fn view(can_start_managed: bool) -> Catalog {
    Catalog {
        swarm: CatalogSwarm {
            enabled: true,
            reason: None,
        },
        roles: Vec::new(),
        capacity: CapacityView {
            can_start_read_only: true,
            can_start_mutating: true,
            can_start_managed,
            active_in_run: 0,
            queue_depth: 0,
            write_lease_holder: None,
            depth_remaining: 4,
            worktree_depth_remaining: 1,
            window_free: 8,
            window_size: 8,
            run_budget_left: 100,
            can_spawn_worktree: true,
            active_rsi_worktrees: 0,
            caller_may_mutate: true,
            caller_depth: 0,
        },
        rsi_swarm_enabled: true,
        adhoc: CatalogAdhoc {
            allowed: true,
            may_create_writers: true,
            child_mutation_ceiling: MutationCapability::Mutating,
            can_delegate: true,
            agents: Vec::new(),
        },
    }
}

#[test]
fn a_full_host_reads_false_for_managed_but_keeps_terminal_flags() {
    let full = catalog(&view(false));
    assert_eq!(full["capacity"]["canStartManaged"], false);
    assert_eq!(full["capacity"]["canStartReadOnly"], true);
    assert_eq!(full["capacity"]["canStartMutating"], true);
    assert_eq!(catalog(&view(true))["capacity"]["canStartManaged"], true);
}
