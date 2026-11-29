//! Migration conformance ledger for the M7 command cutover.
//!
//! The generated command inventory is the single source of truth for what the
//! daemon must eventually serve. This test reads it directly and holds the
//! cutover to three invariants that protect the migration:
//!
//! 1. Safety - the daemon must never serve a `memory` or a non-core (shell)
//!    operation. Memory is a parked area listed in `PARKED_AREAS`. Voice needs
//!    no entry there because every voice operation is shell scoped, so the
//!    non-core rule already keeps it in the desktop process; both are parked for
//!    a future revamp and out of scope for the execd migration.
//! 2. Honesty - every operation `dispatch::is_supported` claims must be a real
//!    core unary operation from the inventory, never an invented or a stream name.
//! 3. Progress - the count of not-yet-migrated core unary operations is pinned
//!    to an exact number that ratchets down as each area lands. Adding an arm
//!    without lowering the number fails the test, so coverage cannot drift.
//!
//! When `EXPECTED_PENDING_UNARY` reaches zero every core unary operation is
//! served and the final slice can require full coverage unconditionally.

use std::collections::BTreeSet;
use std::path::PathBuf;

use serde::Deserialize;

use crate::dispatch::{canvas_stream, harness_stream, is_supported, pty};

/// The top level of `command-inventory.generated.json`.
#[derive(Debug, Deserialize)]
struct Inventory {
    commands: Vec<InventoryCommand>,
}

/// One record from `command-inventory.generated.json`.
#[derive(Debug, Deserialize)]
struct InventoryCommand {
    name: String,
    scope: String,
    lane: String,
    area: String,
}

/// Core unary operations still awaiting a dispatch arm. Ratchet this down by the
/// number of arms added in each area; the test fails until it matches reality.
const EXPECTED_PENDING_UNARY: usize = 0;

/// Core areas parked for a future revamp; the daemon must never serve these.
const PARKED_AREAS: &[&str] = &[];

fn inventory_path() -> PathBuf {
    // The repo layout path contract is fixed (see AGENTS.md), so a manifest
    // relative path to the generated inventory is stable.
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../../packages/core/src/exec-protocol/command-inventory.generated.json")
}

fn load_inventory() -> Vec<InventoryCommand> {
    let path = inventory_path();
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read inventory at {}: {error}", path.display()));
    let inventory: Inventory =
        serde_json::from_str(&raw).expect("the command inventory has a commands array");
    inventory.commands
}

fn is_parked(area: &str) -> bool {
    PARKED_AREAS.contains(&area)
}

#[test]
fn the_daemon_never_serves_a_parked_or_non_core_operation() {
    let inventory = load_inventory();

    for command in &inventory {
        // A parked-area operation must never be served, regardless of scope.
        if is_parked(&command.area) {
            assert!(
                !is_supported(&command.name),
                "operation '{}' is in a parked area ('{}') and must never be served",
                command.name,
                command.area
            );
            continue;
        }
        // A shell operation stays in the desktop process; the daemon never serves it.
        if command.scope != "core" {
            assert!(
                !is_supported(&command.name),
                "operation '{}' is a shell operation and must not be served by the daemon",
                command.name
            );
        }
    }
}

#[test]
fn every_supported_operation_is_a_real_core_unary_operation() {
    let inventory = load_inventory();
    let core_unary: BTreeSet<&str> = inventory
        .iter()
        .filter(|command| {
            command.scope == "core" && command.lane == "unary" && !is_parked(&command.area)
        })
        .map(|command| command.name.as_str())
        .collect();

    // A stream operation must never be answered by the unary router.
    for command in &inventory {
        if command.lane == "stream" {
            assert!(
                !is_supported(&command.name),
                "stream operation '{}' must not be served by the unary dispatch",
                command.name
            );
        }
    }

    // Everything the daemon claims to support must be a genuine core unary op.
    for command in &inventory {
        if is_supported(&command.name) {
            assert!(
                core_unary.contains(command.name.as_str()),
                "'{}' is served but is not a core unary operation",
                command.name
            );
        }
    }
}

#[test]
fn core_unary_migration_progress_is_pinned() {
    let inventory = load_inventory();
    let core_unary: Vec<&str> = inventory
        .iter()
        .filter(|command| {
            command.scope == "core" && command.lane == "unary" && !is_parked(&command.area)
        })
        .map(|command| command.name.as_str())
        .collect();

    let pending: Vec<&str> = core_unary
        .iter()
        .copied()
        .filter(|name| !is_supported(name))
        .collect();

    assert_eq!(
        pending.len(),
        EXPECTED_PENDING_UNARY,
        "core unary migration coverage changed: {} of {} pending. Update \
         EXPECTED_PENDING_UNARY to match after adding or removing dispatch arms.",
        pending.len(),
        core_unary.len()
    );
}

#[test]
fn every_core_stream_operation_has_one_daemon_stream_router() {
    let inventory = load_inventory();
    let core_stream: Vec<&str> = inventory
        .iter()
        .filter(|command| {
            command.scope == "core" && command.lane == "stream" && !is_parked(&command.area)
        })
        .map(|command| command.name.as_str())
        .collect();

    assert_eq!(
        core_stream.len(),
        25,
        "stream inventory changed; audit its router coverage"
    );
    for name in core_stream {
        let routers = [
            pty::supports(name),
            harness_stream::supports(name),
            canvas_stream::supports(name),
        ];
        assert_eq!(
            routers.into_iter().filter(|served| *served).count(),
            1,
            "core stream operation '{name}' must have exactly one daemon stream router"
        );
    }
}

#[test]
fn ssh_host_and_remote_tool_operations_match_daemon_boundary() {
    for core_op in [
        "browse_host_dir",
        "loop_mcp_grant_list",
        "loop_mcp_grant_revoke",
        "loop_mcp_grant_upsert",
        "remote_tool_action",
        "remote_tool_state",
    ] {
        assert!(
            is_supported(core_op),
            "core unary operation '{core_op}' must be served by execd"
        );
    }
    for shell_op in [
        "ssh_host_invoke",
        "ssh_hosts_browse_dir",
        "ssh_hosts_config_list",
        "ssh_hosts_connect",
        "ssh_hosts_disconnect",
        "ssh_hosts_list",
        "ssh_hosts_probe",
        "ssh_hosts_remove",
        "ssh_hosts_update",
    ] {
        assert!(
            !is_supported(shell_op),
            "shell operation '{shell_op}' must stay in the desktop process"
        );
    }
}
